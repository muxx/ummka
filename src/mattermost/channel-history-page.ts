import type {
  GetPostsAroundLastUnreadRequest,
  GetPostsForChannelRequest,
  PostList,
} from "../../vendor/mattermost/index.js";
import {
  type ChannelPostChange,
  channelPostChanges,
} from "./channel-post-records.ts";
import { isMattermostId, isMattermostTime } from "./model-fields.ts";

interface FocusedRead {
  channelId: string;
  collapsedThreads: boolean;
  focusedPostId: string;
  olderEndVerified?: boolean;
  skipFetchThreads?: boolean;
  threadCutoff?: number;
  threadRootId?: string;
}

type ChannelPageRequest =
  | GetPostsForChannelRequest
  | FocusedRead
  | GetPostsAroundLastUnreadRequest;

function channelReadSource(request: ChannelPageRequest) {
  if ("userId" in request) {
    if (request.userId !== "me")
      throw new TypeError("Unread history belongs to the current account.");
    return { kind: "unread" as const };
  }
  if ("focusedPostId" in request) {
    if (!isMattermostId(request.focusedPostId))
      throw new TypeError("Invalid focused post ID.");
    if (
      request.threadCutoff !== undefined &&
      (!isMattermostTime(request.threadCutoff, 0) ||
        (request.threadCutoff > 0 && !isMattermostId(request.threadRootId)))
    )
      throw new TypeError("Invalid thread history access boundary.");
    return {
      kind: "focused" as const,
      postId: request.focusedPostId,
      ...(request.threadCutoff && {
        threadCutoff: request.threadCutoff,
        threadRootId: request.threadRootId,
      }),
    };
  }
  if (request.includeDeleted)
    throw new TypeError(
      "An administrative deleted-post listing cannot describe the visible timeline.",
    );
  for (const anchor of [request.before, request.after]) {
    if (anchor !== undefined && anchor !== "" && !isMattermostId(anchor))
      throw new TypeError("Invalid channel page anchor.");
  }
  if (request.since !== undefined && !isMattermostTime(request.since, 0))
    throw new RangeError("Invalid channel update time.");
  // Mattermost handles a positive since first, followed by after, before, then page.
  if (request.since) return { kind: "since" as const, since: request.since };
  if ((request.page ?? 0) !== 0)
    throw new RangeError(
      "A page offset cannot establish adjacency to the requested post.",
    );
  if (request.after) return { kind: "after" as const, postId: request.after };
  if (request.before)
    return { kind: "before" as const, postId: request.before };
  return { kind: "latest" as const };
}

/** Capture the order and boundaries with the request that produced them, before merging pages. */
export const historyPageSize = 60;
export const maxHistoryPageSize = 200;

export function channelHistoryPage(
  request: ChannelPageRequest,
  page: PostList,
) {
  const source = channelReadSource(request);
  const counted =
    request.skipFetchThreads ||
    source.kind === "unread" ||
    source.kind === "before" ||
    source.kind === "after" ||
    source.kind === "focused";
  return describeChannelHistoryPage(
    request,
    page,
    channelPostChanges(
      request.channelId,
      page,
      request.collapsedThreads,
      counted,
    ),
    source,
  );
}

// A full timestamp-paged response cannot rule out peers at its oldest timestamp.
function provesOlderEnd(request: ChannelPageRequest, count: number) {
  if ("focusedPostId" in request) return request.olderEndVerified === true;
  if ("userId" in request) return false; // The combined response omits the before-side count.
  return (
    count < (request.perPage ?? historyPageSize) &&
    (!request.before || count > 0)
  );
}

export function describeChannelHistoryPage(
  request: ChannelPageRequest,
  page: Omit<PostList, "posts">,
  changes: ChannelPostChange[],
  source = channelReadSource(request),
) {
  const collapsedThreads = request.collapsedThreads ?? false;
  const { order, prevPostId, nextPostId, firstInaccessiblePostTime } = page;
  const ids = new Set(changes.map((change) => change.id));
  if (
    typeof collapsedThreads !== "boolean" ||
    !Array.isArray(order) ||
    order.some((id) => !ids.has(id))
  ) {
    throw new TypeError("Invalid visible channel post order.");
  }
  for (const cursor of [prevPostId, nextPostId]) {
    if (cursor !== undefined && cursor !== "" && !isMattermostId(cursor))
      throw new TypeError("Invalid channel page boundary.");
  }
  if (
    firstInaccessiblePostTime !== undefined &&
    !isMattermostTime(firstInaccessiblePostTime, 0)
  ) {
    throw new TypeError("Invalid channel history access boundary.");
  }
  if (
    source.kind === "focused" &&
    !order.includes(source.postId) &&
    (order.length > 0 || !(source.threadCutoff || firstInaccessiblePostTime))
  ) {
    throw new TypeError(
      "The focused message is missing from its visible page.",
    );
  }
  return {
    channelId: request.channelId,
    collapsedThreads,
    source,
    order: [...order],
    changes,
    prevPostId,
    ...((prevPostId === "" ||
      (prevPostId && (source.kind === "latest" || source.kind === "before"))) &&
      !provesOlderEnd(request, order.length) && { olderEndUnverified: true }),
    nextPostId,
    firstInaccessiblePostTime,
  };
}
