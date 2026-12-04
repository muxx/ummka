import {
  type Configuration,
  ThreadsApi,
  type UserThread,
} from "../../vendor/mattermost/index.js";
import { channelPostChange } from "./channel-post-records.ts";
import {
  type CardExcerptSource,
  threadCardExcerpts,
} from "./integration-cards.ts";
import type { LocalPost } from "./local-history.ts";
import { isMattermostId, isMattermostTime } from "./model-fields.ts";
import type { NativeRequestInit } from "./native-fetch.ts";

import { setThreadFollowing, type ThreadPost } from "./thread-following.ts";

type PageQuery = {
  teamId: string;
  unread: boolean;
  before?: string;
  perPage?: number;
};

function scope(teamId: string) {
  if (!isMattermostId(teamId))
    throw new TypeError("Invalid Mattermost thread list team.");
  return { userId: "me", teamId };
}

type ThreadRoot = LocalPost & { excerptCards?: readonly CardExcerptSource[] };

function visibleRoot(row: UserThread, id: string): ThreadRoot | null {
  const { post } = row;
  if (!post || row.deleteAt !== 0) return null;
  if (!isMattermostId(post.channelId))
    throw new TypeError("Invalid Mattermost thread root channel.");
  const projected = channelPostChange(post.channelId, id, post, {
    priority: "partial",
    embeds: "partial",
  });
  if (projected.kind === "remove") return null;
  if (projected.rootId !== null)
    throw new TypeError("Expected a root post in the Mattermost thread list.");
  const { kind: _kind, ...root } = projected;
  if (root.cards !== undefined) return root;
  const excerptCards = threadCardExcerpts(post);
  return excerptCards?.length ? { ...root, excerptCards } : root;
}

function threadReadState(row: UserThread) {
  if (
    !row ||
    !isMattermostId(row.id) ||
    !isMattermostTime(row.lastViewedAt, 0) ||
    !isMattermostTime(row.unreadReplies, 0) ||
    !isMattermostTime(row.unreadMentions, 0)
  )
    throw new TypeError("Invalid Mattermost thread read state.");
  return {
    id: row.id,
    lastViewedAt: row.lastViewedAt,
    unreadReplies: row.unreadReplies,
    unreadMentions: row.unreadMentions,
  };
}

function threadRow(row: UserThread) {
  const read = threadReadState(row);
  if (
    !isMattermostTime(row.deleteAt, 0) ||
    !isMattermostTime(row.replyCount, 0) ||
    !isMattermostTime(row.lastReplyAt, 0) ||
    typeof row.isUrgent !== "boolean" ||
    !Array.isArray(row.participants)
  )
    throw new TypeError("Invalid Mattermost followed thread.");
  return {
    ...read,
    post: visibleRoot(row, read.id),
    participantIds: row.participants.map((participant) => {
      if (!isMattermostId(participant?.id))
        throw new TypeError("Invalid Mattermost thread participant.");
      return participant.id;
    }),
    replyCount: row.replyCount,
    lastReplyAt: row.lastReplyAt,
    isUrgent: row.isUrgent,
  };
}

type FollowedPage = {
  items: ReturnType<typeof threadRow>[];
  nextBefore: string | null;
};
export type FollowedPageRead = (
  query: PageQuery,
  signal?: AbortSignal,
) => Promise<FollowedPage>;

export async function publishFollowedThreads(
  this: { readFollowedThreads: FollowedPageRead },
  query: PageQuery,
  signal: AbortSignal | undefined,
  publish: (rows: FollowedPage["items"]) => void,
) {
  const page = await this.readFollowedThreads(query, signal);
  publish(page.items);
  return page;
}

export const threadBulkWaitMs = 30_000;

// A stalled server exchange can still commit. Bound how long its caller waits
// while the account retains the exchange to order later conflicting writes.
function waitForThreadWrite<T>(request: Promise<T>, signal?: AbortSignal) {
  return new Promise<T>((resolve, reject) => {
    const abort = () => finish(() => reject(signal?.reason));
    const timer = setTimeout(
      () =>
        finish(() => reject(new Error("Timed out waiting for thread write"))),
      threadBulkWaitMs,
    );
    function finish(settle: () => void) {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      settle();
    }
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    request.then(
      (value) => finish(() => resolve(value)),
      (error) => finish(() => reject(error)),
    );
  });
}

export function accountFollowedThreads(
  config: Configuration,
  whileOpen: <T>(read: () => Promise<T>, signal?: AbortSignal) => Promise<T>,
) {
  const api = new ThreadsApi(config);
  const writes = new Map<Promise<void>, string | null>();
  function write<T>(
    threadId: string | null,
    send: () => Promise<T>,
    signal?: AbortSignal,
  ) {
    // A team operation (null) includes personal threads from every team.
    const waiting = [...writes]
      .filter(
        ([, earlier]) =>
          threadId === null || earlier === null || earlier === threadId,
      )
      .map(([done]) => done);
    const start = () => whileOpen(send, signal);
    const turn = waiting.length
      ? waitForThreadWrite(Promise.all(waiting), signal)
      : undefined;
    const request = turn ? turn.then(start) : start();
    function release() {
      writes.delete(done);
    }
    const done = request.then(release, release);
    writes.set(done, threadId);
    if (threadId !== null) return request;
    const receipt = () => waitForThreadWrite(request, signal);
    return turn ? turn.then(receipt) : receipt();
  }
  return {
    publishFollowedThreads,
    setThreadFollowing(
      teamId: string,
      post: ThreadPost,
      following: boolean,
      signal?: AbortSignal,
    ) {
      return whileOpen(
        () => setThreadFollowing(api, teamId, post, following, signal),
        signal,
      );
    },
    readFollowedThreadState(
      target: { teamId: string; channelId: string; rootId: string },
      signal?: AbortSignal,
    ) {
      return whileOpen(async () => {
        signal?.throwIfAborted();
        const { teamId, channelId, rootId } = target;
        if (
          !isMattermostId(teamId) ||
          !isMattermostId(channelId) ||
          !isMattermostId(rootId)
        )
          throw new TypeError("Invalid Mattermost thread observation target.");
        const response = await api.getUserThreadRaw(
          { userId: "me", teamId, threadId: rootId },
          { signal },
        );
        const row = await response.value();
        signal?.throwIfAborted();
        const state = threadReadState(row);
        const { post } = row;
        if (
          response.raw.status !== 200 ||
          state.id !== rootId ||
          row.deleteAt !== 0 ||
          post?.id !== rootId ||
          post.channelId !== channelId ||
          post.rootId !== "" ||
          post.deleteAt !== 0
        )
          throw new TypeError(
            "Mattermost did not confirm the requested thread.",
          );
        return { ...state, following: true as const };
      }, signal);
    },
    markFollowedThreadRead(
      teamId: string,
      threadId: string,
      timestamp: number,
      signal?: AbortSignal,
      onNativeSend?: () => void,
    ) {
      return write(
        threadId,
        async () => {
          signal?.throwIfAborted();
          if (!isMattermostId(threadId) || !isMattermostTime(timestamp, 1))
            throw new TypeError("Invalid Mattermost thread read target.");
          const options: NativeRequestInit = { signal, onNativeSend };
          const response = await api.updateThreadReadForUserRaw(
            { ...scope(teamId), threadId, timestamp },
            options,
          );
          const result = threadReadState(await response.value());
          signal?.throwIfAborted();
          if (
            response.raw.status !== 200 ||
            result.id !== threadId ||
            result.lastViewedAt !== timestamp
          )
            throw new TypeError(
              "Mattermost did not confirm the requested thread read state.",
            );
          return result;
        },
        signal,
      );
    },
    markThreadUnreadFromPost(
      teamId: string,
      post: ThreadPost,
      signal?: AbortSignal,
      onNativeSend?: () => void,
    ) {
      return write(
        post?.rootId ?? post?.id ?? "",
        async () => {
          signal?.throwIfAborted();
          if (
            !isMattermostId(post?.id) ||
            (post.rootId !== null && !isMattermostId(post.rootId)) ||
            post.rootId === post.id
          )
            throw new TypeError("Invalid Mattermost thread unread target.");
          const threadId = post.rootId ?? post.id;
          const options: NativeRequestInit = { signal, onNativeSend };
          const response = await api.setThreadUnreadByPostIdRaw(
            { ...scope(teamId), threadId, postId: post.id },
            options,
          );
          const result = threadReadState(await response.value());
          signal?.throwIfAborted();
          if (response.raw.status !== 200 || result.id !== threadId)
            throw new TypeError(
              "Mattermost did not confirm the requested unread thread state.",
            );
          return result;
        },
        signal,
      );
    },
    markTeamThreadsRead(teamId: string, signal?: AbortSignal) {
      return write(
        null,
        async () => {
          signal?.throwIfAborted();
          const response = await api.updateThreadsReadForUserRaw(
            scope(teamId),
            {
              signal,
            },
          );
          const result = await response.value();
          signal?.throwIfAborted();
          if (response.raw.status !== 200 || result?.status !== "OK")
            throw new TypeError(
              "Mattermost did not confirm team thread read state.",
            );
        },
        signal,
      );
    },
    readFollowedThreads(query: PageQuery, signal?: AbortSignal) {
      return whileOpen(async () => {
        signal?.throwIfAborted();
        const { teamId, unread, before, perPage = 25 } = query;
        if (
          typeof unread !== "boolean" ||
          (before !== undefined && !isMattermostId(before))
        )
          throw new TypeError(
            "Invalid Mattermost thread list filter or cursor.",
          );
        if (!Number.isInteger(perPage) || perPage < 1 || perPage > 200)
          throw new RangeError(
            "Expected a Mattermost thread page size between 1 and 200.",
          );
        const result = await api.getUserThreads(
          {
            ...scope(teamId),
            unread,
            before,
            perPage,
            extended: true,
            threadsOnly: true,
          },
          { signal },
        );
        signal?.throwIfAborted();
        if (!Array.isArray(result?.threads) || result.threads.length > perPage)
          throw new TypeError("Invalid Mattermost followed thread page.");
        const seen = new Set<string>();
        if (before) seen.add(before);
        let previous = Infinity;
        const items = result.threads.map((raw) => {
          const item = threadRow(raw);
          if (seen.has(item.id) || item.lastReplyAt > previous)
            throw new TypeError(
              "Invalid Mattermost thread page order or repeated root.",
            );
          previous = item.lastReplyAt;
          seen.add(item.id);
          return item;
        });
        return {
          items,
          nextBefore:
            items.length === perPage ? items[items.length - 1].id : null,
        };
      }, signal);
    },
    readFollowedThreadTotals(teamId: string, signal?: AbortSignal) {
      return whileOpen(async () => {
        signal?.throwIfAborted();
        const result = await api.getUserThreads(
          { ...scope(teamId), totalsOnly: true },
          { signal },
        );
        signal?.throwIfAborted();
        if (
          result?.threads !== null ||
          !isMattermostTime(result.total, 0) ||
          !isMattermostTime(result.totalUnreadThreads, 0) ||
          !isMattermostTime(result.totalUnreadMentions, 0) ||
          !isMattermostTime(result.totalUnreadUrgentMentions, 0)
        )
          throw new TypeError("Invalid Mattermost followed thread totals.");
        return {
          total: result.total,
          totalUnreadThreads: result.totalUnreadThreads,
          totalUnreadMentions: result.totalUnreadMentions,
          totalUnreadUrgentMentions: result.totalUnreadUrgentMentions,
        };
      }, signal);
    },
  };
}
