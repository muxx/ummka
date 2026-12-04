import {
  type LocalChannelWindow,
  localHistoryWindowLimit,
} from "../mattermost/local-history.ts";
import type { TimelineAccount } from "./timeline-reader.ts";
import type { ReadingPosition } from "./timeline-viewport.ts";
import { readVisitedSpan } from "./timeline-window-span.ts";
import {
  channelPageSize,
  eventRootIds,
  type RevisitedWindowObserver,
  refreshRevisitedHistory,
} from "./workspace-data.ts";

export async function readCommittedTimeline(
  account: Pick<TimelineAccount, "readChannelWindow">,
  scope: { channelId: string; collapsedThreads: boolean },
  position: ReadingPosition,
  signal: AbortSignal,
  previous?: LocalChannelWindow,
): Promise<{ page: LocalChannelWindow | null; positionLost: boolean }> {
  if (position === "latest") {
    const limit = Math.min(
      localHistoryWindowLimit,
      Math.max(channelPageSize, previous?.posts.length ?? 0),
    );
    const withGaps = Boolean(previous?.gapsBefore?.length);
    let page = await account.readChannelWindow({
      ...scope,
      kind: "latest",
      limit: withGaps ? 1 : limit,
    });
    if (withGaps && page?.posts[0]) {
      signal.throwIfAborted();
      page = await account.readChannelWindow({
        ...scope,
        kind: "around",
        postId: page.posts[0].id,
        includeGaps: true,
        newer: 0,
        older: limit - 1,
      });
    }
    return {
      page: page
        ? await readVisitedSpan(account, scope, page, previous, signal)
        : null,
      positionLost: false,
    };
  }
  const half = channelPageSize / 2;
  for (const [index, postId] of position.entries()) {
    signal.throwIfAborted();
    // Saved windows are newest first. Keep their mounted forward coverage
    // even after an incoming page has reached the local window's limit.
    const present = previous?.posts.findIndex((row) => row.id === postId) ?? -1;
    const visible = position.length - index - 1;
    const incoming = previous?.newer.kind === "end" ? channelPageSize : 0;
    const mountedOlder =
      previous && present >= 0 ? previous.posts.length - present - 1 : 0;
    const capacity = localHistoryWindowLimit - 1;
    // Keep both sides of the mounted window before allocating space to arrivals.
    const olderToKeep = Math.min(mountedOlder, Math.max(0, capacity - visible));
    const forward = Math.max(visible, present) + incoming;
    const newer = Math.min(capacity - olderToKeep, Math.max(half, forward));
    const page = await account.readChannelWindow({
      ...scope,
      kind: "around",
      ...(previous?.gapsBefore?.length && { includeGaps: true }),
      postId,
      newer,
      older: Math.min(Math.max(half, mountedOlder), capacity - newer),
    });
    if (
      page?.posts.some(
        (row) => row.id === postId && row.channelId === scope.channelId,
      )
    )
      return {
        page: await readVisitedSpan(account, scope, page, previous, signal),
        positionLost: false,
      };
  }
  return { page: null, positionLost: true };
}

// A saved scroll position can be well outside the latest server page.
export async function readRevisitedTimeline(
  account: TimelineAccount,
  scope: { channelId: string; collapsedThreads: boolean },
  position: ReadingPosition,
  signal: AbortSignal,
  online: boolean,
  observer: RevisitedWindowObserver,
) {
  const read = () => readCommittedTimeline(account, scope, position, signal);
  const saved = await read();
  const page = saved.page;
  if (!online || position === "latest" || !page) return saved;
  const events = eventRootIds(page.posts);
  if (!events.length) return saved;
  signal.throwIfAborted();
  observer.showSaved(page);
  // A known exterior neighbor includes the entire saved slice in one channel read.
  const cursor =
    page.newer.kind === "more"
      ? { kind: "before" as const, postId: page.newer.postId }
      : page.older.kind === "more"
        ? { kind: "after" as const, postId: page.older.postId }
        : { kind: "latest" as const };
  await refreshRevisitedHistory(
    account,
    { ...scope, ...cursor, perPage: page.posts.length },
    events,
    signal,
    observer.restrict,
  );
  signal.throwIfAborted();
  return read();
}
