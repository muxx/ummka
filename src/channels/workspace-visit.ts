import type { CollectionReadingPlace } from "./CollectionScroll.tsx";
import { conversationShown } from "./conversation-close-selection.ts";
import type { ThreadInboxPlace, ThreadVisitPlace } from "./thread-inbox.ts";
import { readCommittedTimeline } from "./timeline-reprojection.ts";
import type { TimelinePlace } from "./timeline-viewport.ts";
import type {
  ChannelInfoEntry,
  ChannelInfoSource,
} from "./use-channel-info-navigation.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";

export type WorkspaceSection = "inbox" | "drafts" | "directory" | "saved";
export type WorkspaceSurface =
  | WorkspaceSection
  | { stage: ChannelInfoEntry; direct?: ChannelInfoSource };
export type WorkspaceVisit = {
  surface?: WorkspaceSurface;
  coveredBy?: WorkspaceSection | "thread" | "info";
  saved?: CollectionReadingPlace;
  userId: string;
  teamId: string;
  thread?: ThreadVisitPlace;
  inbox?: { channelId: string; list: ThreadInboxPlace };
  channelId: string;
  reading: TimelinePlace | null;
  focusId?: string;
  rootId?: string;
};

// Read the current sidebar even on same-team returns. A visit must not
// re-open a closed direct conversation or grant access to a departed room.
export async function readVisit(
  connection: WorkspaceConnection,
  visit: WorkspaceVisit,
  signal: AbortSignal,
  offlineScope?: { collapsedThreads: boolean },
) {
  const { teamId, channelId, rootId, reading } = visit;
  const sidebar = await connection.readTeamSidebar(teamId);
  signal.throwIfAborted();
  if (!sidebar) return { kind: "failed" } as const;
  const threadChannel = visit.inbox?.channelId ?? channelId;
  for (const id of new Set([channelId, threadChannel])) {
    const room = sidebar.data.channels.find((room) => room.id === id);
    if (!room) return { kind: "unavailable" } as const;
    if (room.kind !== "D" && room.kind !== "G") continue;
    const settings = await connection.readWorkspaceSettings();
    signal.throwIfAborted();
    if (!settings.preferences && !settings.conversationVisibility)
      return { kind: "failed" } as const;
    if (!conversationShown(room, visit.userId, settings))
      return { kind: "unavailable" } as const;
  }
  const root = rootId
    ? await connection.readSavedPost(threadChannel, rootId)
    : null;
  signal.throwIfAborted();
  const anchors = reading?.anchors
    .filter((anchor) => anchor.published)
    .map((anchor) => anchor.id);
  if (offlineScope && anchors?.length) {
    const { page } = await readCommittedTimeline(
      connection,
      { channelId, ...offlineScope },
      anchors,
      signal,
    );
    signal.throwIfAborted();
    if (!page) return { kind: "offline" } as const;
  }
  return {
    kind: "ready",
    sidebar,
    anchors,
    root:
      root &&
      root.channelId === threadChannel &&
      root.id === rootId &&
      !root.rootId
        ? root
        : null,
  } as const;
}
