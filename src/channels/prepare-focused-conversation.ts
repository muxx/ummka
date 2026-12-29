import { mergePostObservation } from "../mattermost/channel-post-records.ts";
import type {
  LocalChannelWindow,
  LocalPost,
} from "../mattermost/local-history.ts";
import { prepareChannelWindow } from "./timeline-window-span.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";

type Account = Pick<
  WorkspaceConnection,
  "prepareOpeningPosts" | "readChannelWindow" | "refreshChannelHistory"
>;

const neighbors = 30;

function aroundPost(scope: {
  channelId: string;
  collapsedThreads: boolean;
  postId: string;
}) {
  return {
    ...scope,
    kind: "around" as const,
    older: neighbors,
    newer: neighbors,
  };
}

// A saved return has an address, not a signed post to merge into the window.
export async function readSavedChannelFocus(
  account: Account,
  scope: Parameters<typeof aroundPost>[0],
  signal: AbortSignal,
) {
  const page = await account.readChannelWindow(aroundPost(scope), { signal });
  signal.throwIfAborted();
  if (!page) return;
  const post = page.posts.find(
    (row) => row.id === scope.postId && row.channelId === scope.channelId,
  );
  if (
    !post ||
    (scope.collapsedThreads && post.rootId) ||
    post.createAt <= page.firstInaccessiblePostTime
  )
    return;
  const prepared: PreparedConversation = {
    status: "ready",
    anchorId: post.id,
    page: await prepareChannelWindow(account, page, signal),
  };
  signal.throwIfAborted();
  return { post, prepared };
}

/** Prepare the channel around a resolved navigation target on the same account. */
export async function prepareFocusedConversation(
  account: Account,
  post: LocalPost,
  collapsedThreads: boolean,
  signal: AbortSignal,
  online = true,
  reading?: { root?: LocalPost },
  select: (page: LocalChannelWindow) => LocalChannelWindow = (page) => page,
) {
  signal.throwIfAborted();
  const focusedReply = (
    reading
      ? reading.root
      : collapsedThreads && post.rootId
  )
    ? post
    : undefined;
  const anchor = reading?.root ?? post;
  const anchorId = reading ? anchor.id : (focusedReply?.rootId ?? post.id);
  const scope = {
    channelId: post.channelId,
    collapsedThreads,
    postId: anchorId,
  };
  const around = aroundPost(scope);
  let page = await account.readChannelWindow(around, { signal });
  signal.throwIfAborted();
  if (!page) {
    if (!online) return { status: "offline" } as const;
    const result = await account.refreshChannelHistory(
      {
        ...scope,
        kind: "focused",
        perPage: neighbors,
        ...(anchor.id === anchorId &&
          anchor.rootId && { parentId: anchor.rootId }),
      },
      signal,
    );
    signal.throwIfAborted();
    if (result.kind === "superseded") return { status: "superseded" } as const;
    if (result.kind === "inaccessible")
      return {
        status: "inaccessible",
        firstInaccessiblePostTime: result.firstInaccessiblePostTime,
      } as const;
    page = await account.readChannelWindow(around, { signal });
    signal.throwIfAborted();
  }
  if (page) page = select(page);
  const hasAnchor = (page: LocalChannelWindow) =>
    page.posts.some(
      (row) => row.id === anchorId && row.channelId === scope.channelId,
    );
  if (!page || !hasAnchor(page)) return { status: "unavailable" } as const;
  const selected = page;
  const prepared = select(
    await prepareChannelWindow(
      account,
      reading
        ? {
            ...page,
            posts: page.posts.map((row) =>
              row.id === anchorId
                ? // SQLite already ordered the point observation against overlapping history reads.
                  mergePostObservation(
                    row,
                    { ...row, ...anchor, threadSummary: row.threadSummary },
                    "refresh",
                  )
                : row,
            ),
          }
        : page,
      signal,
      () => hasAnchor(select(selected)),
    ),
  );
  signal.throwIfAborted();
  if (!hasAnchor(prepared)) return { status: "unavailable" } as const;
  return {
    status: "ready" as const,
    page: prepared,
    anchorId,
    ...(focusedReply && { focusedReply }),
  };
}

export type PreparedConversation = Extract<
  Awaited<ReturnType<typeof prepareFocusedConversation>>,
  { status: "ready" }
> & { takeSaved?: () => "ready" | "invalid" | "expired" };
