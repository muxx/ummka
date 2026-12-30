import { invoke } from "@tauri-apps/api/core";
import type { FollowedPageRead } from "./account-followed-threads.ts";
import type { createChannelHistoryChanges } from "./channel-history-changes.ts";

type Query = Parameters<FollowedPageRead>[0];
type Items = Awaited<ReturnType<FollowedPageRead>>["items"];
type ResultPage =
  | { kind: "saved"; items: Items }
  | { kind: "pending"; token: string }
  | { kind: "missing" | "applied" | "superseded" };
type History = Pick<
  ReturnType<typeof createChannelHistoryChanges>,
  "publishAfterCommit"
>;

export type InboxSnapshot = Pick<
  ReturnType<typeof threadInboxHistory>,
  "restore" | "clear" | "emptyUnread"
>;

// Share the account publication queue with edits and access restrictions.
// No network request runs inside it. A cache failure cannot undo a server receipt.
export function threadInboxHistory(
  rid: number,
  history: History,
  lifetime: AbortSignal,
) {
  let lastWrite: Promise<unknown> | undefined;
  const reads = new Set<(team: string | null, root?: string) => void>();
  async function execute(
    teamId: string | null,
    operation: Record<string, unknown>,
  ) {
    try {
      return await invoke<ResultPage>("thread_inbox_history", {
        rid,
        teamId,
        operation,
      });
    } catch {
      return;
    }
  }
  function write(teamId: string | null, operation: Record<string, unknown>) {
    lastWrite = history.publishAfterCommit(() => execute(teamId, operation));
  }
  function clear(teamId: string | null, threadId?: string) {
    if (lifetime.aborted) return;
    for (const invalidate of reads) invalidate(teamId, threadId);
    write(teamId, { kind: "clear", ...(threadId && { threadId }) });
  }
  return {
    async restore(
      { teamId, unread }: Query,
      signal: AbortSignal,
      show: (items: Items) => void,
    ) {
      const removed = new Set<string>();
      let retired = false;
      function invalidate(team: string | null, root?: string) {
        if (team && team !== teamId) return;
        if (root) removed.add(root);
        else retired = true;
      }
      reads.add(invalidate);
      try {
        await history.publishAfterCommit(async () => {
          if (lifetime.aborted || signal.aborted || retired) return;
          const page = await execute(teamId, { kind: "read", unread });
          if (lifetime.aborted || signal.aborted || retired) return;
          if (page?.kind !== "saved" || !page.items.length) return;
          if (!page.items.some((row) => removed.has(row.id))) show(page.items);
        });
      } finally {
        reads.delete(invalidate);
      }
    },
    clear,
    emptyUnread(teamId: string, keep: boolean) {
      if (!lifetime.aborted) write(teamId, { kind: "emptyUnread", keep });
    },
    channelsRead(
      channels: string[],
      collapsed?: () => Promise<boolean | undefined>,
    ) {
      if (!channels.length || lifetime.aborted) return;
      lastWrite = history.publishAfterCommit(async () => {
        if (collapsed && (await collapsed().catch(() => false))) return;
        await execute(null, { kind: "channelsRead", channels });
      });
    },
    drain: () => lastWrite,
    begin(
      { teamId, unread, before, perPage = 25 }: Query,
      signal?: AbortSignal,
    ) {
      if (before !== undefined || perPage !== 25) return;
      const reservation = history.publishAfterCommit(async () => {
        if (!lifetime.aborted && !signal?.aborted)
          return execute(teamId, { kind: "begin", unread });
      });
      return (items: Items) => {
        if (signal?.aborted || lifetime.aborted) return;
        // Queue the accepted page synchronously so close drains it. SQLite
        // checks the reservation against intervening clears and newer reads.
        lastWrite = history.publishAfterCommit(async () => {
          const pending = await reservation;
          if (pending?.kind !== "pending") return;
          const rows = items.flatMap((row) => {
            if (!row.post) return [];
            const { channelId, createAt, updateAt } = row.post;
            return [
              {
                id: row.id,
                channelId,
                createAt,
                updateAt,
                participantIds: row.participantIds,
                lastViewedAt: row.lastViewedAt,
                lastReplyAt: row.lastReplyAt,
                replyCount: row.replyCount,
                unreadReplies: row.unreadReplies,
                unreadMentions: row.unreadMentions,
                isUrgent: row.isUrgent,
              },
            ];
          });
          await execute(teamId, {
            kind: "publish",
            unread,
            token: pending.token,
            rows,
          });
        });
      };
    },
  };
}
