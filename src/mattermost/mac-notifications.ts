import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ResponseError } from "../../vendor/mattermost/index.js";
import type { NotificationReadingAddress } from "../channels/use-account-post-observer.ts";
import type { EntryLanguage } from "../entry/language.ts";
import type {
  ChannelEventNotice,
  ChannelPostChange,
} from "./account-channel-events.ts";
import { directoryProblem } from "./account-directory-error.ts";
import type {
  AccountEventListener,
  AccountEventSource,
} from "./account-event-connections.ts";
import { type DesktopUnread, dockLabel } from "./desktop-unread.ts";

type Created = Extract<ChannelPostChange, { kind: "created" }>;
type Reading = (
  address: Omit<NotificationReadingAddress, "account">,
) => boolean;
type Changes = {
  channels: Set<string>;
  threads: boolean;
  full: boolean;
  reconcileCards: boolean;
  peers: boolean;
  bulkReads: number;
  cleared: ClearFilter[];
  posts: Map<string, Created>;
};
const empty = (): Changes => ({
  channels: new Set(),
  threads: false,
  full: false,
  reconcileCards: false,
  peers: false,
  bulkReads: 0,
  cleared: [],
  posts: new Map(),
});
type ClearFilter = {
  channel?: string;
  post?: string;
  through?: number;
  thread?: string;
  threadsOnly?: boolean;
  views?: Record<string, number>;
};
function clear(server: string, user: string, filter: ClearFilter = {}) {
  return invoke("clear_mac_notifications", {
    filter: { server, user, ...filter },
  });
}

function observeAccount(
  account: AccountEventSource,
  locale: EntryLanguage,
  publish: (value: DesktopUnread) => void,
  reading: Reading,
  authorize: () => Promise<boolean>,
) {
  const owner = new AbortController();
  const signal = AbortSignal.any([owner.signal, account.connection.lifetime]);
  const seen = new Set<string>();
  let pending = empty();
  let processing: Changes | undefined;
  let lastPost = -Infinity;
  let burst = 0;
  let active = false;
  type Card = NonNullable<
    Awaited<ReturnType<typeof account.connection.prepareDesktopPost>>
  >;
  function cleared(card: Card, filters: ClearFilter[]) {
    return filters.some(
      (f) =>
        (!f.post || f.post === card.postId) &&
        (!f.channel || f.channel === card.channelId) &&
        (f.thread === undefined || f.thread === card.thread) &&
        (!f.threadsOnly || Boolean(card.thread)) &&
        (f.through === undefined ||
          (!card.force && card.createAt <= f.through)),
    );
  }
  async function readAfterBulk(card: Card, batch: Changes, checked: number) {
    if (!card.thread || card.force) return false;
    while (checked !== batch.bulkReads) {
      checked = batch.bulkReads;
      const state = await account.connection.readFollowedThreadState(
        {
          rootId: card.thread,
          teamId: card.deliveryTeamId,
          channelId: card.channelId,
        },
        signal,
      );
      signal.throwIfAborted();
      if (state.lastViewedAt >= card.createAt) return true;
    }
    return false;
  }
  function confirmThreadReads() {
    if (processing?.posts.size) processing.bulkReads++;
    if (pending.posts.size) pending.bulkReads++;
    pending.reconcileCards = true;
  }
  async function reconcileThreads() {
    type Thread = Parameters<
      typeof account.connection.readFollowedThreadState
    >[0];
    const delivered = await invoke<Thread[]>("delivered_mac_threads", {
      rid: account.connection.rid,
    });
    for (const address of delivered) {
      signal.throwIfAborted();
      const scope = { channel: address.channelId, thread: address.rootId };
      try {
        const state = await account.connection.readFollowedThreadState(
          address,
          signal,
        );
        signal.throwIfAborted();
        dismiss({ ...scope, through: state.lastViewedAt });
      } catch (error) {
        if (
          error instanceof ResponseError &&
          [403, 404].includes(error.response.status)
        ) {
          if (!signal.aborted) dismiss(scope);
        } else throw error;
      }
    }
  }
  let retry: ReturnType<typeof setTimeout> | undefined;
  let delay = 1000;
  signal.addEventListener("abort", () => clearTimeout(retry), { once: true });
  function retrySnapshot() {
    if (signal.aborted || retry !== undefined) return;
    retry = setTimeout(() => {
      retry = undefined;
      pending.full = true;
      schedule();
    }, delay);
    delay = Math.min(delay * 2, 60_000);
  }
  async function flush() {
    active = true;
    try {
      while (
        !signal.aborted &&
        (pending.full ||
          pending.channels.size ||
          pending.threads ||
          pending.peers)
      ) {
        const batch = pending;
        processing = batch;
        pending = empty();
        try {
          const value = await account.connection.readDesktopUnread(
            batch.full
              ? null
              : {
                  channels: [...batch.channels],
                  threads: batch.threads,
                  ...(batch.peers && { peers: true }),
                },
            signal,
          );
          signal.throwIfAborted();
          publish(value);
          if (value.views)
            void clear(account.serverUrl, account.userId, {
              views: value.views,
            }).catch(() =>
              console.warn("Could not reconcile Mac channel notifications"),
            );
          if (batch.full || batch.reconcileCards) {
            try {
              await reconcileThreads();
              if (batch.full) {
                clearTimeout(retry);
                retry = undefined;
                delay = 1000;
              }
            } catch {
              if (!signal.aborted) {
                retrySnapshot();
                console.warn("Could not reconcile Mac thread notifications");
              }
            }
          }
          for (const change of batch.posts.values()) {
            if (seen.has(change.postId) || !(await authorize())) continue;
            try {
              const content = await account.connection.prepareDesktopPost(
                change,
                locale,
                signal,
              );
              signal.throwIfAborted();
              if (!content) continue;
              const checked = batch.bulkReads;
              if (
                (checked && (await readAfterBulk(content, batch, 0))) ||
                cleared(content, batch.cleared) ||
                reading(content)
              )
                continue;
              signal.throwIfAborted();
              const delivered = await invoke<boolean>("post_mac_notification", {
                rid: account.connection.rid,
                notice: {
                  ...content,
                  title: `${content.siteName || new URL(account.serverUrl).host} · ${content.title}`,
                },
              });
              if (
                delivered &&
                (signal.aborted ||
                  cleared(content, batch.cleared) ||
                  (batch.bulkReads !== checked &&
                    (await readAfterBulk(content, batch, checked))))
              ) {
                dismiss({ post: change.postId });
                continue;
              }
              if (delivered) {
                seen.add(change.postId);
                if (seen.size > 256) {
                  const first = seen.values().next();
                  if (!first.done) seen.delete(first.value);
                }
              }
            } catch {
              if (!signal.aborted)
                console.warn(
                  "Could not deliver a Mattermost post notification",
                );
            }
          }
        } catch (error) {
          if (!signal.aborted && typeof directoryProblem(error) === "string") {
            publish({ mentions: 0, unread: false });
            dismiss({});
          } else retrySnapshot();
          if (!signal.aborted)
            console.warn("Could not synchronize the desktop unread count");
        }
      }
    } finally {
      processing = undefined;
      active = false;
    }
  }
  function schedule() {
    if (!active) void flush();
  }
  function dismiss(filter: ClearFilter) {
    if (pending.posts.size) pending.cleared.push(filter);
    if (processing?.posts.size) processing.cleared.push(filter);
    void clear(account.serverUrl, account.userId, filter).catch(() =>
      console.warn("Could not clear Mac notifications"),
    );
  }
  function notice(notice: ChannelEventNotice) {
    if (signal.aborted) return;
    switch (notice.kind) {
      case "posts":
        for (const change of notice.changes) {
          pending.channels.add(change.channelId);
          pending.threads ||= change.rootId !== null;
          if (change.kind === "created") {
            const now = performance.now();
            if (now - lastPost >= 100) burst = 0;
            lastPost = now;
            if (++burst <= 5) pending.posts.set(change.postId, change);
          }
          if (change.kind === "deleted") {
            pending.posts.delete(change.postId);
            dismiss({ post: change.postId });
          }
        }
        break;
      case "ownReadChange":
        if (notice.scope === "channelViews")
          for (const id of Object.keys(notice.channelTimes)) {
            pending.channels.add(id);
            dismiss({
              channel: id,
              through: notice.channelTimes[id],
              thread: "",
            });
          }
        else if (notice.scope === "channelUnread")
          pending.channels.add(notice.channelId);
        else {
          pending.threads = true;
          if (notice.scope === "thread")
            dismiss({
              channel: notice.channelId,
              thread: notice.threadId,
              through: notice.timestamp,
            });
          else if (notice.scope === "channelThreads")
            dismiss({
              channel: notice.channelId,
              threadsOnly: true,
              through: notice.timestamp,
            });
          else confirmThreadReads();
        }
        break;
      case "followedThreadsChanged":
        pending.threads = true;
        pending.reconcileCards = true;
        break;
      case "channelStateChanged":
        pending.channels.add(notice.channelId);
        break;
      case "ownChannelMembership":
        if (notice.change === "left") dismiss({ channel: notice.channelId });
        pending.full = true;
        break;
      case "collapsePreference":
      case "reconcile":
        pending.full = true;
        break;
      default:
        return;
    }
    schedule();
  }
  const detach = account.connection.subscribeDesktopReads(
    (channels, threads, viewed) => {
      for (const id of channels) pending.channels.add(id);
      pending.threads ||= threads;
      if (threads) confirmThreadReads();
      if (viewed)
        for (const [id, time] of Object.entries(viewed))
          dismiss({ channel: id, through: time, thread: "" });
      schedule();
    },
  );
  return {
    notice,
    refreshPeers() {
      pending.peers = true;
      schedule();
    },
    close: () => {
      owner.abort();
      detach();
    },
  };
}

export function macNotifications(locale: EntryLanguage) {
  const accounts = new Map<string, ReturnType<typeof observeAccount>>();
  const unread = new Map<string, DesktopUnread>();
  let focused: { server: string; user: string; reading: Reading } | undefined;
  let permission: Promise<boolean> | undefined;
  let badge: Promise<void> = Promise.resolve();
  let label: string | undefined;
  let badgesAllowed = false;
  function authorize() {
    permission ??= invoke<boolean>("authorize_mac_notifications")
      .then(async (allowed) => {
        badgesAllowed = await invoke<boolean>("mac_badges_enabled");
        update();
        return allowed;
      })
      .catch(() => false);
    return permission;
  }
  function update() {
    const next = badgesAllowed ? dockLabel(unread.values()) : undefined;
    if (label === next) return;
    label = next;
    badge = badge
      .then(async () => {
        if (label === next) await getCurrentWindow().setBadgeLabel(next);
      })
      .catch(() => {
        label = undefined;
        console.warn("Could not update the Mac Dock badge");
      });
  }
  const listener: AccountEventListener = {
    opened(account) {
      void authorize();
      const session = observeAccount(
        account,
        locale,
        (value) => {
          unread.set(account.serverUrl, value);
          update();
        },
        (address) =>
          focused?.server === account.serverUrl &&
          focused.user === account.userId &&
          focused.reading(address),
        authorize,
      );
      accounts.set(account.serverUrl, session);
      session.notice({ kind: "reconcile" });
    },
    notice(account, event) {
      accounts.get(account.serverUrl)?.notice(event);
    },
    audience(account, change) {
      const session = accounts.get(account.serverUrl);
      if (change.kind === "activeMembersChanged") session?.refreshPeers();
      if (
        change.kind === "policyChanged" ||
        (change.kind === "teamDeparture" && change.own)
      )
        session?.notice({ kind: "reconcile" });
    },
    closed(server, user, removed) {
      accounts.get(server)?.close();
      accounts.delete(server);
      unread.delete(server);
      update();
      if (removed)
        void clear(server, user).catch(() =>
          console.warn("Could not remove the signed-out account notifications"),
        );
    },
  };
  return {
    listener,
    refreshPermission() {
      permission = undefined;
      if (accounts.size) void authorize();
    },
    registerReading(server: string, user: string, reading: Reading) {
      const current = { server, user, reading };
      focused = current;
      return () => {
        if (focused === current) focused = undefined;
      };
    },
  };
}
