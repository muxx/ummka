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
  clear(teamId: string): void;
};

// Share the account publication queue with edits and access restrictions.
// No network request runs inside it. A cache failure cannot undo a server receipt.
export function threadInboxHistory(
  rid: number,
  history: History,
  lifetime: AbortSignal,
) {
  function run(
    teamId: string,
    operation: object,
    signal?: AbortSignal,
    show?: (items: Items) => void,
  ) {
    return history.publishAfterCommit(async () => {
      if (lifetime.aborted || signal?.aborted) return;
      const result = await invoke<ResultPage>("thread_inbox_history", {
        rid,
        teamId,
        operation,
      }).catch(() => undefined);
      if (lifetime.aborted || signal?.aborted) return;
      if (result?.kind === "saved" && result.items.length) show?.(result.items);
      return result;
    });
  }
  return {
    async restore(
      { teamId, unread }: Query,
      signal: AbortSignal,
      show: (items: Items) => void,
    ) {
      await run(teamId, { kind: "read", unread }, signal, show);
    },
    clear(teamId: string) {
      void run(teamId, { kind: "clear" });
    },
    begin(
      { teamId, unread, before, perPage = 25 }: Query,
      signal?: AbortSignal,
    ) {
      if (before !== undefined || perPage !== 25) return;
      const reservation = run(teamId, { kind: "begin", unread }, signal);
      return async (items: Items) => {
        const pending = await reservation;
        if (pending?.kind !== "pending" || signal?.aborted) return;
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
        await run(
          teamId,
          { kind: "publish", unread, token: pending.token, rows },
          signal,
        );
      };
    },
  };
}
