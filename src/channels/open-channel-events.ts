import { ResponseError } from "../../vendor/mattermost/index.js";
import type { ChannelHistoryNotice } from "../mattermost/account-channel-events.ts";
import { isChannelSystemEvent } from "../mattermost/channel-event-details.ts";
import { readEventReceipt } from "../mattermost/channel-event-receipts.ts";
import type {
  LiveHistoryAccess,
  LocalChannelWindow,
} from "../mattermost/local-history.ts";
import {
  PostObservationSuperseded,
  retryPostObservation,
} from "../mattermost/message-anchors.ts";
import type {
  openThreadReplyWindow,
  ReplyPageObserver,
} from "./thread-reply-window.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";

import { channelPageSize, temporaryHistoryFailure } from "./workspace-data.ts";

type Scope = {
  channelId: string;
  collapsedThreads: boolean;
  page: LocalChannelWindow | null;
  visibleIds: readonly string[];
  thread: ReturnType<typeof openThreadReplyWindow> | null;
  threadOnly?: boolean;
  firstVisibleReply?: string;
  onHistoryAccess?: (access: LiveHistoryAccess) => void;
  onThreadDeleted?: (rootId: string) => void;
  onThreadPage?: ReplyPageObserver;
};
type Account = Pick<
  WorkspaceConnection,
  | "refreshChannelHistory"
  | "applyChannelPostEvents"
  | "readSavedPost"
  | "readThreadPage"
>;

async function isUnavailable(error: unknown, signal: AbortSignal) {
  signal.throwIfAborted();
  if (
    !(error instanceof ResponseError) ||
    ![403, 404].includes(error.response.status)
  )
    return false;
  await error.response.body?.cancel().catch(() => {});
  signal.throwIfAborted();
  return true;
}

export function readEventChannelHistory(
  account: Pick<Account, "refreshChannelHistory">,
  query: Parameters<Account["refreshChannelHistory"]>[0],
  signal: AbortSignal,
) {
  return retryPostObservation(async () => {
    const read = await account.refreshChannelHistory(query, signal);
    signal.throwIfAborted();
    if (read.kind === "superseded") throw new PostObservationSuperseded();
    return read;
  }, signal);
}

export async function applyOpenChannelEvents(
  account: Account,
  scope: Scope,
  notice: ChannelHistoryNotice,
  signal: AbortSignal,
) {
  const { channelId, collapsedThreads, page, thread } = scope;
  const addresses =
    notice.kind === "posts"
      ? notice.changes.filter(
          (row) =>
            row.channelId === channelId &&
            (!scope.threadOnly ||
              row.postId === thread?.rootId ||
              row.rootId === thread?.rootId),
        )
      : [];
  if (notice.kind === "posts" && !addresses.length) return;
  const changes = new Map<string, (typeof addresses)[number]>();
  for (const row of addresses)
    if (changes.get(row.postId)?.kind !== "deleted")
      changes.set(row.postId, row);
  signal.throwIfAborted();
  const rootChange = thread && changes.get(thread.rootId);
  // The signed address is already proof. Close the reply editor before the
  // SQLite commit can retire an addressed post in the channel projection.
  if (thread && rootChange && thread.deleteRoot(rootChange))
    scope.onThreadDeleted?.(thread.rootId);
  const visible = new Set(scope.visibleIds);
  const roots = new Map<string, "thread" | "event-count">();
  async function refresh(
    query: Parameters<Account["refreshChannelHistory"]>[0],
  ) {
    const result = await readEventChannelHistory(account, query, signal);
    const cutoff =
      result.kind === "inaccessible"
        ? (result.channelCutoff ?? result.firstInaccessiblePostTime)
        : result.firstInaccessiblePostTime;
    if (cutoff)
      scope.onHistoryAccess?.({
        kind: "cutoff",
        time: cutoff,
      });
    return result;
  }
  const query = { channelId, collapsedThreads };
  let channelProof: Promise<boolean> | undefined;
  function readLatest() {
    // A page without an anchor tests channel content access independently of a post.
    return refresh({ ...query, kind: "latest" }).then(
      () => true,
      async (error) => {
        if (await isUnavailable(error, signal)) return false;
        throw error;
      },
    );
  }
  function confirmChannelRead() {
    channelProof ??= readLatest();
    return channelProof;
  }
  function hide(postId: string, kind: "body" | "unavailable") {
    scope.onHistoryAccess?.({ kind, postId });
  }
  function commit(rows: typeof addresses) {
    return retryPostObservation(async () => {
      const result = await account.applyChannelPostEvents(
        channelId,
        rows,
        signal,
      );
      signal.throwIfAborted();
      if (result.result.kind === "superseded")
        throw new PostObservationSuperseded();
      return result;
    }, signal);
  }
  // These signed removals are final even when a later network read fails.
  const deletions = [...changes.values()].filter(
    (row) => row.kind === "deleted",
  );
  if (deletions.length) {
    const removed = await commit(deletions);
    if (thread && deletions.some((row) => row.rootId === thread.rootId))
      await thread.refreshEvents(false, deletions, removed.changes, signal);
  }
  const remaining = addresses.filter(
    (row) => changes.get(row.postId)?.kind !== "deleted",
  );
  const changedRoots = new Set<string>();
  for (const row of changes.values()) {
    if (
      !scope.threadOnly &&
      row.rootId &&
      row.kind !== "edited" &&
      changes.get(row.rootId)?.kind !== "deleted"
    )
      changedRoots.add(row.rootId);
  }
  for (const id of changedRoots) {
    const mounted = page?.posts.find((post) => post.id === id);
    if (
      collapsedThreads &&
      (mounted || visible.has(id) || thread?.rootId === id)
    ) {
      roots.set(id, "thread");
      continue;
    }
    // A cached event still gates its discussion when the reader pages back to it.
    const root = mounted ?? (await account.readSavedPost(channelId, id));
    signal.throwIfAborted();
    if (root && isChannelSystemEvent(root.type)) roots.set(id, "event-count");
  }
  signal.throwIfAborted();
  // A deleted root can no longer prove access to its channel on an inbox
  // reconciliation. Use the existing channel-scoped read for that open draft.
  const reconcileChannel =
    notice.kind === "reconcile" &&
    (!scope.threadOnly || thread?.getSnapshot().unavailable === "deleted");
  const published = scope.threadOnly
    ? []
    : addresses.filter(
        (row) =>
          row.kind === "created" &&
          changes.get(row.postId)?.kind !== "deleted" &&
          (!collapsedThreads || !row.rootId),
      );
  if (reconcileChannel || published.length) {
    try {
      const committed = published.length
        ? await readEventReceipt(published, signal, collapsedThreads)
        : undefined;
      if (committed?.channelDenied) return "forbidden";
      if (committed?.head?.collapsed === collapsedThreads) {
        if (committed.head.cutoff)
          scope.onHistoryAccess?.({
            kind: "cutoff",
            time: committed.head.cutoff,
          });
      } else if (!(await readLatest())) return "forbidden";
    } catch (error) {
      if (await isUnavailable(error, signal)) return "forbidden";
      throw error;
    }
  }
  if (notice.kind === "reconcile") {
    if (!scope.threadOnly && notice.recoverUnreadChannel === channelId)
      await refresh({
        ...query,
        kind: "unread",
        older: channelPageSize / 2,
        newer: channelPageSize / 2,
      });
    const rows = page?.posts.filter((post) => visible.has(post.id)) ?? [];
    if (rows.length) {
      try {
        await refresh({
          ...query,
          kind: "since",
          since: Math.max(1, Math.min(...rows.map((row) => row.updateAt)) - 1),
        });
      } catch (error) {
        if (await isUnavailable(error, signal)) return "forbidden";
        throw error;
      }
    }
  }
  for (const [postId, purpose] of roots) {
    try {
      const result = await refresh({
        ...query,
        kind: "focused",
        postId,
        perPage: 1,
      });
      if (result.kind === "inaccessible" && result.channelCutoff !== undefined)
        hide(postId, "body");
      if (result.kind === "inaccessible" && thread?.rootId === postId)
        thread.unavailable("limited", result.firstInaccessiblePostTime);
    } catch (error) {
      if (!(await isUnavailable(error, signal))) {
        // A signed deletion already invalidated the count. Keep delivering the
        // batch when only its replacement count could not be fetched.
        if (purpose === "event-count" && temporaryHistoryFailure(error)) {
          if (error instanceof ResponseError)
            void error.response.body?.cancel().catch(() => {});
          continue;
        }
        throw error;
      }
      // Focused reads combine the thread and its neighbors. Check each scope
      // separately before withholding the channel or the exact root.
      if (!(await confirmChannelRead())) return "forbidden";
      let exact: Awaited<ReturnType<Account["readThreadPage"]>>;
      try {
        exact = await retryPostObservation(
          () =>
            account.readThreadPage(
              { ...query, rootId: postId, direction: "up", perPage: 1 },
              signal,
            ),
          signal,
        );
        signal.throwIfAborted();
      } catch (cause) {
        if (!(await isUnavailable(cause, signal))) throw cause;
        hide(postId, "unavailable");
        if (thread?.rootId === postId) thread.unavailable("forbidden");
        continue;
      }
      if (exact.kind === "page") throw error;
      hide(postId, "body");
      if (thread?.rootId === postId)
        thread.unavailable("limited", exact.firstInaccessiblePostTime);
    }
  }
  const kept: typeof addresses = [];
  const inThread = thread?.getSnapshot();
  for (const row of changes.values()) {
    if (row.kind !== "edited") continue;
    if (
      visible.has(row.postId) ||
      thread?.rootId === row.postId ||
      inThread?.replies.some((reply) => reply.id === row.postId) ||
      (await account.readSavedPost(channelId, row.postId))
    )
      kept.push(row);
    signal.throwIfAborted();
  }
  const applied = kept.length ? await commit(kept) : null;
  if (applied) {
    for (const id of applied.refused ?? []) hide(id, "unavailable");
    if (applied.refused?.length && !(await confirmChannelRead()))
      return "forbidden";
  }
  signal.throwIfAborted();
  if (
    thread &&
    (notice.kind === "reconcile" ||
      remaining.some(
        (row) => row.postId === thread.rootId || row.rootId === thread.rootId,
      ))
  )
    await thread.refreshEvents(
      notice.kind === "reconcile",
      remaining,
      applied?.changes ?? [],
      signal,
      scope.firstVisibleReply,
      scope.onThreadPage,
    );
}
