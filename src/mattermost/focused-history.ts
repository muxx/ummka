import type { PostList, PostsApi } from "../../vendor/mattermost/index.js";
import { describeChannelHistoryPage } from "./channel-history-page.ts";
import {
  type ChannelPostChange,
  channelPostChanges,
  mergePostObservation,
} from "./channel-post-records.ts";

interface FocusedNeighborsRequest {
  channelId: string;
  anchorId: string;
  collapsedThreads: boolean;
  perPage?: number;
  skipFetchThreads?: boolean;
  collapsedThreadsExtended?: boolean;
}

/** Read the two sides with the caller's account client; the focus thread is already available. */
export async function readFocusedNeighbors(
  api: PostsApi,
  {
    channelId,
    anchorId,
    collapsedThreads,
    perPage = 30,
    skipFetchThreads = false,
    collapsedThreadsExtended = false,
  }: FocusedNeighborsRequest,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  if (!channelId.trim() || !anchorId.trim()) {
    throw new TypeError("Focused history requires a channel ID and a post ID.");
  }
  if (!Number.isSafeInteger(perPage) || perPage < 1) {
    throw new RangeError(
      "The number of history neighbors must be a positive integer.",
    );
  }
  const page = {
    channelId,
    page: 0,
    perPage,
    skipFetchThreads,
    collapsedThreads,
    collapsedThreadsExtended,
  };
  const [after, before] = await Promise.all([
    api.getPostsForChannel({ ...page, after: anchorId }, { signal }),
    api.getPostsForChannel({ ...page, before: anchorId }, { signal }),
  ]);
  return { after, before, olderLimit: perPage };
}

interface FocusedHistoryParts {
  olderLimit?: number;
  parentId?: string;
  channelId: string;
  collapsedThreads: boolean;
  anchorId: string;
  after: PostList;
  thread: PostList;
  before: PostList;
}

/** Build the channel timeline around a post, keeping extra thread replies available by ID. */
export function assembleFocusedHistory({
  olderLimit = 30,
  channelId,
  collapsedThreads,
  anchorId,
  parentId,
  after,
  thread,
  before,
}: FocusedHistoryParts) {
  const threadCutoff = thread.firstInaccessiblePostTime ?? 0;
  const signedAnchor = thread.posts?.[anchorId];
  const threadRootId = signedAnchor
    ? signedAnchor.rootId || anchorId
    : (parentId ?? anchorId);
  if (parentId && parentId !== threadRootId)
    throw new TypeError("Focused reply has an unexpected parent.");
  const request = {
    channelId,
    collapsedThreads,
    focusedPostId: anchorId,
    threadCutoff,
    threadRootId,
  };
  const missing = !thread.posts || !Object.hasOwn(thread.posts, anchorId);
  if (missing && !(thread.order?.length === 0 && threadCutoff > 0))
    throw new Error("The focused post is missing from its thread.");
  if (!after.order || !after.posts || !before.order || !before.posts) {
    throw new Error("A channel page is missing its order or posts.");
  }
  const changes = new Map<string, ChannelPostChange>();
  for (const page of missing ? [after, before] : [after, thread, before]) {
    for (const row of channelPostChanges(
      channelId,
      page,
      collapsedThreads,
      // Both flat neighbor queries and the exact thread anchor calculate ReplyCount.
      true,
    )) {
      const previous = changes.get(row.id);
      if (previous?.kind === "remove") continue;
      // Deletions are unversioned in the writer protocol, so a stale visible
      // copy must not mask a removal from another response.
      changes.set(
        row.id,
        row.kind === "remove"
          ? row
          : mergePostObservation(previous, row, "refresh", {
              // This page goes to SQLite. Its reminder must come from the selected version.
              retainEarlierReminder: false,
            }),
      );
    }
  }
  return describeChannelHistoryPage(
    {
      ...request,
      olderEndVerified:
        !!before.order.length && before.order.length < olderLimit,
    },
    {
      order: missing ? [] : [...after.order, anchorId, ...before.order],
      nextPostId: missing ? "" : after.nextPostId,
      prevPostId: missing ? "" : before.prevPostId,
      firstInaccessiblePostTime: Math.max(
        after.firstInaccessiblePostTime ?? 0,
        before.firstInaccessiblePostTime ?? 0,
      ),
    },
    [...changes.values()],
  );
}
