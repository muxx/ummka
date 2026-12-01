import {
  type LocalChannelWindow,
  localHistoryWindowLimit,
} from "../mattermost/local-history.ts";
import type { TimelineAccount } from "./timeline-reader.ts";
import type { ReadingPosition } from "./timeline-viewport.ts";
import { channelPageSize } from "./workspace-data.ts";

export async function readCommittedTimeline(
  account: Pick<TimelineAccount, "readChannelWindow">,
  scope: { channelId: string; collapsedThreads: boolean },
  position: ReadingPosition,
  signal: AbortSignal,
  previous?: LocalChannelWindow,
): Promise<{ page: LocalChannelWindow | null; positionLost: boolean }> {
  if (position === "latest") {
    const page = await account.readChannelWindow({
      ...scope,
      kind: "latest",
      limit: channelPageSize,
    });
    return { page, positionLost: false };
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
      postId,
      newer,
      older: Math.min(Math.max(half, mountedOlder), capacity - newer),
    });
    if (
      page?.posts.some(
        (row) => row.id === postId && row.channelId === scope.channelId,
      )
    )
      return { page, positionLost: false };
  }
  return { page: null, positionLost: true };
}
