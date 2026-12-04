import type {
  GetPostsForChannelRequest,
  Post,
  PostList,
  PostsApi,
} from "../../vendor/mattermost/index.js";
import { channelHistoryPage } from "./channel-history-page.ts";
import type { ChannelPostChange } from "./channel-post-records.ts";
import {
  assembleFocusedHistory,
  readFocusedNeighbors,
} from "./focused-history.ts";
import {
  type LiveHistoryAccess,
  localHistoryWindowLimit,
  withheldBodies,
} from "./local-history.ts";
import { isMattermostId, isMattermostTime } from "./model-fields.ts";

export type ChannelRefreshRequest = {
  channelId: string;
  collapsedThreads: boolean;
  collapsedThreadsExtended?: boolean;
  skipFetchThreads?: boolean;
} & (
  | { kind: "latest"; perPage?: number }
  | { kind: "unread"; newer: number; older: number }
  | { kind: "focused"; postId: string; parentId?: string; perPage?: number }
  | { kind: "before" | "after"; postId: string; perPage?: number }
  | {
      kind: "gap";
      postId: string;
      createAt: number;
      before?: string;
      upperTies: readonly string[];
    }
  | { kind: "since"; since: number }
);

export type ChannelRefreshResult =
  | { kind: "applied"; firstInaccessiblePostTime?: number }
  | { kind: "superseded"; retainedOrder?: string[] }
  | {
      kind: "inaccessible";
      firstInaccessiblePostTime: number;
      channelCutoff?: number;
    };

interface ChannelHistoryWriter {
  publishAfterCommit<T>(operation: () => Promise<T>): Promise<T>;
  begin(channelId: string): Promise<number>;
  store(
    load: number,
    page: ReturnType<typeof channelHistoryPage>,
  ): Promise<
    ChannelRefreshResult & { confirmed: string[]; withheld?: string[] }
  >;
  cancel(load: number): Promise<void>;
}

function checkRequest(request: ChannelRefreshRequest) {
  if (
    !isMattermostId(request.channelId) ||
    typeof request.collapsedThreads !== "boolean" ||
    [request.skipFetchThreads, request.collapsedThreadsExtended].some(
      (flag) => flag !== undefined && typeof flag !== "boolean",
    )
  )
    throw new TypeError("Invalid Mattermost channel or thread mode.");
  if (request.kind === "unread") {
    const { older, newer } = request;
    if (
      ![older, newer].every((n) => Number.isInteger(n) && n >= 0) ||
      1 + older + newer > 200
    )
      throw new RangeError("Expected an unread window of at most 200 posts.");
    return;
  }
  if (request.kind === "since") {
    if (!isMattermostTime(request.since, 1))
      throw new RangeError("Invalid history update time.");
    return;
  }
  if (request.kind === "gap") {
    if (
      !isMattermostId(request.postId) ||
      !isMattermostTime(request.createAt, 0) ||
      !request.upperTies.includes(request.postId) ||
      !request.upperTies.every(isMattermostId) ||
      (request.before !== undefined && !isMattermostId(request.before))
    )
      throw new TypeError("Invalid visible channel gap.");
    return;
  }
  if (!["latest", "focused", "before", "after"].includes(request.kind))
    throw new TypeError("Invalid history operation.");
  if (request.kind !== "latest" && !isMattermostId(request.postId))
    throw new TypeError("Invalid history anchor.");
  if (
    request.kind === "focused" &&
    request.parentId !== undefined &&
    (!isMattermostId(request.parentId) || request.parentId === request.postId)
  )
    throw new TypeError("Invalid parent of focused reply.");
  const size = request.perPage ?? 60;
  if (!Number.isInteger(size) || size < 1 || size > 200)
    throw new RangeError("Expected a channel page size between 1 and 200.");
}

// Offset pages are search results until one response overlaps the mounted block
// and adds a neighbor. Never concatenate pages with different orders for timestamp ties.
async function readGapPage(
  api: PostsApi,
  query: GetPostsForChannelRequest,
  boundary: Extract<ChannelRefreshRequest, { kind: "gap" }>,
  signal: AbortSignal,
): Promise<{ source: PostList; anchor: string }> {
  const size = localHistoryWindowLimit;
  let page = 0;
  let perPage = size;
  let cutoff = 0;
  const seen = new Set<string>();
  const upper = new Set(boundary.upperTies);
  for (;;) {
    signal.throwIfAborted();
    const response = await api.getPostsForChannel(
      { ...query, page, perPage },
      { signal },
    );
    const { order, posts } = response;
    if (
      !order ||
      !posts ||
      order.length > perPage ||
      order.some((id) => !posts[id])
    )
      throw new TypeError("Invalid channel gap page.");
    cutoff = Math.max(cutoff, response.firstInaccessiblePostTime ?? 0);
    const anchor = order.find((id) => upper.has(id));
    // The server can reorder ties. Any member of the mounted upper block
    // can prove overlap, but a page containing only that block cannot advance it.
    if (
      anchor &&
      order.some(
        (id) =>
          !upper.has(id) &&
          (posts[id].createAt ?? Infinity) <= boundary.createAt,
      )
    )
      return {
        anchor,
        source: {
          ...response,
          nextPostId: undefined,
          firstInaccessiblePostTime: cutoff,
        },
      };
    const last = order.at(-1);
    if (
      !last ||
      order.length < perPage ||
      (posts[last].createAt ?? 0) < boundary.createAt ||
      order.every((id) => seen.has(id)) ||
      cutoff >= boundary.createAt
    ) {
      if (cutoff)
        return {
          anchor: boundary.postId,
          source: { order: [], posts: {}, firstInaccessiblePostTime: cutoff },
        };
      throw new Error("The channel page did not confirm the visible gap.");
    }
    for (const id of order) seen.add(id);
    const end = page * perPage + order.length;
    perPage = size;
    page = Math.floor(end / perPage);
    if (upper.has(last)) {
      // Overlap the last mounted row with the next part of the server order.
      while (end % perPage === 0) perPage--;
      page = Math.floor((end - 1) / perPage);
    }
  }
}

async function fetchPage(
  api: PostsApi,
  request: ChannelRefreshRequest,
  signal: AbortSignal,
) {
  const {
    channelId,
    collapsedThreads,
    collapsedThreadsExtended = false,
    // Flat latest/since need this flag to return counts. Around an anchor, the
    // server counts either way and the full response also keeps related posts.
    skipFetchThreads = !collapsedThreads &&
      (request.kind === "latest" ||
        request.kind === "since" ||
        request.kind === "gap"),
  } = request;
  const mode = { collapsedThreads, collapsedThreadsExtended, skipFetchThreads };
  if (request.kind === "gap") {
    const { source, anchor } = await readGapPage(
      api,
      { channelId, ...mode, before: request.before },
      request,
      signal,
    );
    const page = channelHistoryPage(
      { channelId, ...mode, focusedPostId: anchor },
      source,
    );
    return { page, source: [source] };
  }
  if (request.kind === "unread") {
    const query = {
      userId: "me",
      channelId,
      ...mode,
      limitBefore: request.older,
      limitAfter: request.newer + 1,
    };
    const response = await api.getPostsAroundLastUnread(query, { signal });
    return { page: channelHistoryPage(query, response), source: [response] };
  }
  if (request.kind === "focused") {
    const anchorId = request.postId;
    const [neighbors, thread] = await Promise.all([
      readFocusedNeighbors(
        api,
        { channelId, anchorId, ...mode, perPage: request.perPage ?? 30 },
        signal,
      ),
      api.getPostThread(
        {
          postId: anchorId,
          ...mode,
          direction: "down",
          perPage: 60,
        },
        { signal },
      ),
    ]);
    const page = assembleFocusedHistory({
      channelId,
      collapsedThreads,
      anchorId,
      parentId: request.parentId,
      thread,
      ...neighbors,
    });
    return { page, source: [neighbors.after, thread, neighbors.before] };
  }
  const query: GetPostsForChannelRequest = { channelId, ...mode };
  if (request.kind === "since") {
    query.since = request.since;
  } else {
    query.page = 0;
    query.perPage = request.perPage ?? 60;
    if (request.kind === "before" || request.kind === "after")
      query[request.kind] = request.postId;
  }
  const response = await api.getPostsForChannel(query, { signal });
  return { page: channelHistoryPage(query, response), source: [response] };
}

/** Take the account's SQLite revision before starting any HTTP work. */
export async function refreshChannelHistory(
  api: PostsApi,
  writer: ChannelHistoryWriter,
  input: ChannelRefreshRequest,
  signal?: AbortSignal,
  committed?: (
    posts: readonly ChannelPostChange[],
    forwardOrder?: readonly string[],
    access?: readonly LiveHistoryAccess[],
  ) => void,
  observePosts?: (posts: Iterable<Post>) => void,
): Promise<ChannelRefreshResult> {
  signal?.throwIfAborted();
  const request = { ...input };
  checkRequest(request);
  const load = await writer.begin(request.channelId);
  const controller = new AbortController();
  const abort = () => controller.abort(signal?.reason);
  signal?.addEventListener("abort", abort, { once: true });
  let snapshot: Awaited<ReturnType<typeof fetchPage>>;
  try {
    signal?.throwIfAborted();
    snapshot = await fetchPage(api, request, controller.signal);
    signal?.throwIfAborted();
  } catch (error) {
    // For a focus request, stop the sibling reads before releasing their shared ticket.
    controller.abort(error);
    await writer.cancel(load);
    throw signal?.aborted ? signal.reason : error;
  } finally {
    signal?.removeEventListener("abort", abort);
  }
  // The host consumes a ticket before parsing the page and owns this transaction to completion.
  return writer.publishAfterCommit(async () => {
    if (signal?.aborted) {
      await writer.cancel(load);
      throw signal.reason;
    }
    const { page, source } = snapshot;
    const { confirmed, withheld, ...result } = await writer.store(load, page);
    const accepted = new Set(confirmed);
    const changes = page.changes.filter((change) => accepted.has(change.id));
    if (!signal?.aborted && changes.length && observePosts)
      observePosts(currentPosts(changes, source));
    const forward =
      result.kind === "applied" &&
      (page.source.kind === "latest" ||
        page.source.kind === "after" ||
        ((page.source.kind === "focused" || page.source.kind === "unread") &&
          page.nextPostId === ""));
    if (result.kind !== "superseded" || changes.length || withheld?.length) {
      const order = forward
        ? page.order.filter((id) => accepted.has(id))
        : undefined;
      const access: LiveHistoryAccess[] = withheldBodies(withheld) ?? [];
      if (result.kind !== "superseded" && page.firstInaccessiblePostTime)
        access.push({ kind: "cutoff", time: page.firstInaccessiblePostTime });
      if (
        result.kind !== "superseded" &&
        page.source.kind === "focused" &&
        page.source.threadCutoff
      ) {
        if (!page.source.threadRootId)
          throw new TypeError(
            "Focused history restriction is missing its thread root.",
          );
        access.push({
          kind: "cutoff",
          time: page.source.threadCutoff,
          rootId: page.source.threadRootId,
        });
      }
      if (access.length) committed?.(changes, order, access);
      else committed?.(changes, order);
    } else if (
      result.retainedOrder?.length ||
      page.firstInaccessiblePostTime ||
      (page.source.kind === "focused" && page.source.threadCutoff)
    ) {
      committed?.([]);
    }
    if (
      result.kind === "inaccessible" &&
      page.source.kind === "focused" &&
      page.source.threadCutoff
    ) {
      return { ...result, channelCutoff: page.firstInaccessiblePostTime ?? 0 };
    }
    // An entirely inaccessible recent page can leave a populated window in SQLite.
    return result.kind === "applied" && page.firstInaccessiblePostTime
      ? { ...result, firstInaccessiblePostTime: page.firstInaccessiblePostTime }
      : result;
  });
}

function* currentPosts(
  changes: readonly ChannelPostChange[],
  source: PostList[],
) {
  const saved = new Map(
    changes.flatMap((row) =>
      row.kind === "save" ? [[row.id, row.updateAt]] : [],
    ),
  );
  for (const page of source)
    for (const post of Object.values(page.posts ?? {}))
      if (post.id && saved.has(post.id) && saved.get(post.id) === post.updateAt)
        yield post;
}
