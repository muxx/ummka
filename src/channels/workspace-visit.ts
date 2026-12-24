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
  coveredBy?: WorkspaceSection;
  teamId: string;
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
) {
  const { teamId, channelId, rootId, reading } = visit;
  const sidebar = await connection.readTeamSidebar(teamId);
  signal.throwIfAborted();
  if (!sidebar) return { kind: "failed" } as const;
  if (!sidebar.data.channels.some((room) => room.id === channelId))
    return { kind: "unavailable" } as const;
  const root = rootId
    ? await connection.readSavedPost(channelId, rootId)
    : null;
  signal.throwIfAborted();
  const anchors = reading?.anchors
    .filter((anchor) => anchor.published)
    .map((anchor) => anchor.id);
  return {
    kind: "ready",
    sidebar,
    anchors,
    root:
      root && root.channelId === channelId && root.id === rootId && !root.rootId
        ? root
        : null,
  } as const;
}
