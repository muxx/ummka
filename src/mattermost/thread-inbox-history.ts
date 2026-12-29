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

export type InboxSnapshot = {
  restore(
    query: Query,
    signal: AbortSignal,
    show: (items: Items) => void,
  ): Promise<void>;
  clear(teamId: string | null, threadId?: string): void;
  emptyUnread(teamId: string): void;
};

// Share the account publication queue with edits and access restrictions.
// No network request runs inside it. A cache failure cannot undo a server receipt.
export function threadInboxHistory(
  rid: number,
  history: History,
  lifetime: AbortSignal,
) {
  let lastWrite: Promise<unknown> | undefined;
  let revision = 0;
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
  function run(
    teamId: string | null,
    operation: { kind: string; [key: string]: unknown },
    signal?: AbortSignal,
    show?: (items: Items) => void,
  ) {
    const started = revision;
    return history.publishAfterCommit(async () => {
      // A confirmed change must reach disk even if the UI closes while
      // the operation is waiting behind a previous publication.
      if (
        operation.kind !== "clear" &&
        operation.kind !== "emptyUnread" &&
        (lifetime.aborted || signal?.aborted)
      )
        return;
      const result = await execute(teamId, operation);
      if (operation.kind === "begin") return result;
      if (lifetime.aborted || signal?.aborted || revision !== started) return;
      if (result?.kind === "saved" && result.items.length) show?.(result.items);
      return result;
    });
  }
  function clear(teamId: string | null, threadId?: string) {
    if (lifetime.aborted) return;
    revision++;
    lastWrite = run(teamId, { kind: "clear", ...(threadId && { threadId }) });
  }
  return {
    async restore(
      { teamId, unread }: Query,
      signal: AbortSignal,
      show: (items: Items) => void,
    ) {
      await run(teamId, { kind: "read", unread }, signal, show);
    },
    clear,
    emptyUnread(teamId: string) {
      if (!lifetime.aborted) lastWrite = run(teamId, { kind: "emptyUnread" });
    },
    drain: () => lastWrite,
    begin(
      { teamId, unread, before, perPage = 25 }: Query,
      signal?: AbortSignal,
    ) {
      if (before !== undefined || perPage !== 25) return;
      const reservation = run(teamId, { kind: "begin", unread }, signal);
      return (items: Items) => {
        if (signal?.aborted || lifetime.aborted) return;
        // Queue the accepted page synchronously so close drains it. SQLite
        // checks the reservation against intervening clears and newer reads.
        lastWrite = history.publishAfterCommit(async () => {
          const pending = await reservation;
          if (pending?.kind !== "pending") return;
          const rows = items.flatMap(
            ({
              post,
              id,
              participantIds,
              lastViewedAt,
              lastReplyAt,
              replyCount,
              unreadReplies,
              unreadMentions,
              isUrgent,
            }) =>
              post
                ? [
                    {
                      id,
                      channelId: post.channelId,
                      createAt: post.createAt,
                      updateAt: post.updateAt,
                      participantIds,
                      lastViewedAt,
                      lastReplyAt,
                      replyCount,
                      unreadReplies,
                      unreadMentions,
                      isUrgent,
                    },
                  ]
                : [],
          );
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
