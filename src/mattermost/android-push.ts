import { invoke } from "@tauri-apps/api/core";
import { type Post, ResponseError } from "../../vendor/mattermost/index.js";
import type { ChannelEventNotice } from "./account-channel-events.ts";
import { releaseErrorBody } from "./account-directory-error.ts";
import type { ThreadReadReceipt } from "./account-followed-threads.ts";
import { isMattermostId, isMattermostTime } from "./model-fields.ts";

// A tap can wait behind another link while the same user signs in again.
export async function matchesAndroidPush(rid: number, expected: string) {
  try {
    const [current] = await invoke<[string, string[]]>("android_push_cards", {
      rid,
      remove: [],
      snapshot: expected,
    });
    return current === expected;
  } catch {
    return false;
  }
}

type Dependencies = {
  channel: (id: string) => Promise<number | undefined>;
  post: (id: string) => Promise<Post>;
  threadMode: () => Promise<boolean>;
  context: (channel: string) => Promise<{
    collapsed: boolean;
    teamId: string;
    channel?: { type?: string };
  } | null>;
  thread: (address: {
    channelId: string;
    teamId: string;
    rootId: string;
  }) => Promise<{ lastViewedAt: number }>;
};

type RemoteRead = Extract<ChannelEventNotice, { kind: "ownReadChange" }>;

type Unread = {
  scope: "channelUnread";
  channelId: string;
  lastViewedAt: number;
};

// Serialize only the short native calls for this login. A held post lookup must
// never delay a subsequent read or mark-unread.
const pending = new WeakMap<Dependencies, Promise<unknown>>();
const unread = new WeakMap<Dependencies, Map<string, number>>();
let sequence = 0;

export function clearRemoteAndroidReads(
  rid: number,
  notice: RemoteRead,
  signal: AbortSignal,
  read: Dependencies,
) {
  return clearAndroidReads(
    rid,
    notice.scope === "channelViews" ? notice.channelTimes : undefined,
    notice.scope !== "channelViews",
    signal,
    read,
    notice,
  );
}

// FCM carries no channel, team or read time. Compare only the recipient's
// active cards with signed post data and a confirmed Mattermost receipt.
export async function clearAndroidReads(
  rid: number,
  views: Record<string, number> | "latest" | undefined,
  threads: boolean,
  signal: AbortSignal,
  read: Dependencies,
  remote?: RemoteRead | ThreadReadReceipt | Unread,
) {
  const started = ++sequence;
  if (remote?.scope === "channelUnread") {
    const changes = unread.get(read) ?? new Map<string, number>();
    changes.set(remote.channelId, started);
    unread.set(read, changes);
    views = { [remote.channelId]: remote.lastViewedAt };
  }
  // A broadcast can still be queued outside the app when this read arrives.
  // Retain explicit boundaries only. A collapsed reply needs its own receipt.
  const receipts =
    remote?.scope === "thread"
      ? [
          {
            channel: remote.channelId,
            thread: remote.threadId,
            through: remote.timestamp,
          },
        ]
      : views && views !== "latest"
        ? Object.entries(views).map(([channel, through]) => ({
            channel,
            through,
          }))
        : [];
  const cards = async (remove: string[], snapshot?: string) => {
    const call = () =>
      invoke<[string, string[]]>("android_push_cards", {
        rid,
        remove,
        snapshot,
        ...(!snapshot && receipts.length ? { receipts } : {}),
      });
    const previous = pending.get(read);
    const next = previous ? previous.then(call, call) : call();
    pending.set(read, next);
    try {
      return await next;
    } finally {
      if (pending.get(read) === next) pending.delete(read);
    }
  };
  const [snapshot, posts] = await cards([]);
  if (remote?.scope === "channelUnread") return;
  const remove: string[] = [];
  const channels = new Map<string, string>();
  const latest = new Map<string, number | undefined>();
  const contexts = new Map<
    string,
    Awaited<ReturnType<Dependencies["context"]>>
  >();
  for (const id of posts) {
    signal.throwIfAborted();
    if (!isMattermostId(id)) continue;
    try {
      const post = await read.post(id);
      const { channelId, rootId, createAt } = post;
      if (
        post.id !== id ||
        !isMattermostId(channelId) ||
        !isMattermostTime(createAt, 1)
      )
        continue;
      if (
        remote?.scope === "thread" &&
        (remote.threadId !== rootId ||
          (remote.channelId !== undefined && remote.channelId !== channelId))
      )
        continue;
      if (remote?.scope === "channelThreads" && remote.channelId !== channelId)
        continue;
      if (post.deleteAt) {
        remove.push(id);
        continue;
      }
      if (remote?.scope === "thread") {
        // The signed write or event identifies one root and its read boundary.
        if (
          isMattermostTime(remote.timestamp, 0) &&
          createAt <= remote.timestamp
        )
          remove.push(id);
        continue;
      }
      channels.set(id, channelId);
      let through = views === "latest" ? undefined : views?.[channelId];
      let channelReceipt = views === "latest";
      if (rootId && !isMattermostId(rootId)) continue;
      // A signed channel view covers flat replies without a membership
      // read. A collapsed reply needs its own thread receipt.
      if (
        rootId &&
        !threads &&
        (through === undefined || (await read.threadMode()))
      )
        continue;
      if (rootId && threads) {
        if (!contexts.has(channelId))
          contexts.set(channelId, await read.context(channelId));
        const context = contexts.get(channelId);
        if (!context) continue;
        if (context.collapsed) {
          channelReceipt = false;
          if (
            remote?.scope === "teamThreads" &&
            context.teamId !== remote.teamId &&
            context.channel?.type !== "D" &&
            context.channel?.type !== "G"
          )
            continue;
          through = (
            await read.thread({ channelId, teamId: context.teamId, rootId })
          ).lastViewedAt;
          if (remote && "timestamp" in remote && remote.timestamp !== null)
            through = Math.min(through, remote.timestamp);
        }
      }
      if (channelReceipt) {
        if (!latest.has(channelId))
          latest.set(channelId, await read.channel(channelId));
        through = latest.get(channelId);
      }
      if (isMattermostTime(through, 0) && createAt <= through) remove.push(id);
    } catch (error) {
      // A failed observation is not a read. Other cards can still be checked.
      if (error instanceof ResponseError) await releaseErrorBody(error);
    }
  }
  signal.throwIfAborted();
  // A signed unread can supersede an earlier view during a separate post GET.
  const current = remove.filter(
    (id) => (unread.get(read)?.get(channels.get(id) ?? "") ?? 0) <= started,
  );
  if (current.length) await cards(current, snapshot);
}
