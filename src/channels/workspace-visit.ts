import type { TeamSidebar } from "../mattermost/team-sidebar.ts";
import type { CollectionReadingPlace } from "./CollectionScroll.tsx";
import { conversationShown } from "./conversation-close-selection.ts";
import type { DirectoryVisit } from "./DirectoryPosition.tsx";
import { readSavedThread } from "./read-saved-thread.ts";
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
  coveredBy?: WorkspaceSection | "thread" | "info" | "activity";
  saved?: CollectionReadingPlace;
  userId: string;
  teamId: string;
  thread?: ThreadVisitPlace;
  inbox?: { channelId: string; list: ThreadInboxPlace };
  channelId: string | null;
  directory?: DirectoryVisit;
  reading: TimelinePlace | null;
  focusId?: string;
  rootId?: string;
};

// Read the current sidebar even on same-team returns. A visit must not
// re-open a closed direct conversation or grant access to a departed room.
export async function readVisitSidebar(
  connection: WorkspaceConnection,
  visit: Pick<WorkspaceVisit, "teamId" | "channelId" | "inbox" | "userId">,
  signal: AbortSignal,
  snapshot?: TeamSidebar,
  selectionSettings?:
    | import("../mattermost/workspace-preferences.ts").SavedWorkspaceSettings
    | null,
) {
  const { teamId, channelId } = visit;
  const sidebar = snapshot ?? (await connection.readTeamSidebar(teamId));
  signal.throwIfAborted();
  if (!sidebar) return { kind: "failed", missingSidebar: true } as const;
  const threadChannel = visit.inbox?.channelId ?? channelId;
  for (const id of new Set([channelId, threadChannel])) {
    if (!id) continue;
    const room = sidebar.data.channels.find((room) => room.id === id);
    if (!room) return { kind: "unavailable" } as const;
    if (room.kind !== "D" && room.kind !== "G") continue;
    if (selectionSettings === null) return { kind: "failed" } as const;
    const settings =
      selectionSettings ?? (await connection.readWorkspaceSettings());
    signal.throwIfAborted();
    if (!settings.preferences && !settings.conversationVisibility)
      return { kind: "failed" } as const;
    if (!conversationShown(room, visit.userId, settings))
      return { kind: "unavailable" } as const;
  }
  return { kind: "ready", sidebar, threadChannel } as const;
}

// Read selection and visibility together after the tentative team write.
// A retained sidebar on its own cannot confirm a departed team.
export async function readSelectedVisitSidebar(
  connection: WorkspaceConnection,
  visit: Pick<WorkspaceVisit, "teamId" | "channelId" | "userId">,
  signal: AbortSignal,
) {
  const snapshot = await connection.readTeamSidebar(visit.teamId, {
    requireSelected: true,
  });
  signal.throwIfAborted();
  if (!snapshot) return { kind: "failed" } as const;
  const { selectionSettings, ...rooms } = snapshot;
  return readVisitSidebar(
    connection,
    visit,
    signal,
    rooms,
    selectionSettings ?? null,
  );
}

export async function readVisit(
  connection: WorkspaceConnection,
  visit: WorkspaceVisit,
  signal: AbortSignal,
  offlineScope?: { collapsedThreads: boolean },
) {
  const access = await readVisitSidebar(connection, visit, signal);
  if (access.kind !== "ready") return access;
  const { sidebar, threadChannel } = access;
  const { teamId, channelId, rootId, reading } = visit;
  const root =
    rootId && threadChannel
      ? await connection.readSavedPost(threadChannel, rootId)
      : null;
  signal.throwIfAborted();
  const anchors = reading?.anchors
    .filter((anchor) => anchor.published)
    .map((anchor) => anchor.id);
  if (offlineScope && rootId && threadChannel) {
    if (!root) return { kind: "offline" } as const;
    const { snapshot } = await readSavedThread(
      connection,
      { teamId, channelId: threadChannel, rootId, ...offlineScope },
      visit.thread?.place,
      undefined,
      undefined,
      signal,
      "prepare",
    );
    signal.throwIfAborted();
    if (snapshot.kind !== "ready") return { kind: "offline" } as const;
  }
  if (offlineScope && channelId && anchors?.length) {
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
