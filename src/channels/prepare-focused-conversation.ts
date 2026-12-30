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

/** A saved link supplies only its address. Only a signed observation can update the row. */
export async function prepareFocusedConversation(
  account: Account,
  post: LocalPost | Pick<LocalPost, "channelId" | "id">,
  collapsedThreads: boolean,
  signal: AbortSignal,
  online = true,
  reading?: { root?: LocalPost },
  select: (page: LocalChannelWindow) => LocalChannelWindow = (page) => page,
  retryMiss?: () => boolean,
) {
  signal.throwIfAborted();
  const resolved = "rootId" in post ? post : undefined;
  const focusedReply = (
    reading
      ? reading.root
      : collapsedThreads && resolved?.rootId
  )
    ? resolved
    : undefined;
  const anchor = reading?.root ?? resolved;
  const anchorId = reading?.root?.id ?? focusedReply?.rootId ?? post.id;
  const scope = {
    channelId: post.channelId,
    collapsedThreads,
    postId: anchorId,
  };
  const around = {
    ...scope,
    kind: "around" as const,
    older: neighbors,
    newer: neighbors,
  };
  async function read() {
    // Recheck an overlapping miss before reporting offline or requesting history.
    for (;;) {
      const page = await account.readChannelWindow(around, { signal });
      signal.throwIfAborted();
      if (page || !retryMiss?.()) return page;
    }
  }
  let page = await read();
  signal.throwIfAborted();
  if (!page) {
    if (!online || !resolved) return { status: "offline" } as const;
    const result = await account.refreshChannelHistory(
      {
        ...scope,
        kind: "focused",
        perPage: neighbors,
        ...(anchor?.id === anchorId &&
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
    page = await read();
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
      reading && anchor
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
> & {
  takeSaved?: () => "ready" | "invalid" | "expired";
  onSavedMiss?: () => void;
};
