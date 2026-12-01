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
  previousLatest?: LocalChannelWindow,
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
    // Saved windows are newest first. Maintain their forward coverage while
    // anchored at the previous view, and leave room for one incoming page.
    const present = previousLatest?.posts.findIndex((row) => row.id === postId);
    const visible = position.length - index - 1;
    const forward =
      present === undefined
        ? visible
        : Math.max(visible, present) + channelPageSize;
    const newer = Math.min(
      localHistoryWindowLimit - 1,
      Math.max(half, forward),
    );
    const page = await account.readChannelWindow({
      ...scope,
      kind: "around",
      postId,
      newer,
      older: Math.min(half, localHistoryWindowLimit - 1 - newer),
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
