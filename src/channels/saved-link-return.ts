import type { JoinedTeam } from "../mattermost/joined-teams.ts";
import {
  isPostHidden,
  type LocalChannelWindow,
  type LocalPost,
} from "../mattermost/local-history.ts";
import { inspectPostTarget } from "./inspect-post-target.ts";
import {
  type PreparedConversation,
  prepareFocusedConversation,
} from "./prepare-focused-conversation.ts";
import type { PublishedReadingOrigin } from "./published-reading-history.ts";
import { threadHistoryAccount } from "./read-saved-thread.ts";
import {
  recoverThreadProbe,
  type StoredThreadSeed,
  threadJumpPost,
} from "./thread-reply-window.ts";
import type { ChannelHistoryAccess } from "./timeline-reader.ts";
import { restrictedPage } from "./timeline-window-span.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { channelPageSize, workspaceFailure } from "./workspace-data.ts";
import { readVisitSidebar } from "./workspace-visit.ts";

export type ChannelReturnScope = {
  userId: string;
  channelId: string | null;
  teamId: string;
  access: ReadonlyMap<string, ChannelHistoryAccess>;
};

// Keep the window valid through the queued sidebar selection.
export function watchChannelReturn(
  connection: WorkspaceConnection,
  origin: PublishedReadingOrigin,
  invalidate: () => void,
) {
  const source = (id: string) => id === origin.postId || id === origin.rootId;
  let thread: StoredThreadSeed | undefined;
  let valid = true;
  let stale = false;
  const changed = () => {
    valid = false;
    invalidate();
  };
  let subscribed = true;
  const unsubscribe = connection.subscribeToChannelHistory(
    origin.channelId,
    (_source, posts, _order, _time, _reaction, access) => {
      if (
        access?.some((a) => a.kind !== "cutoff" && source(a.postId)) ||
        posts?.some((p) => p.kind === "remove" && source(p.id))
      )
        changed();
      else stale = true;
    },
    undefined,
    (change) => {
      if (
        change.kind === "left" ||
        (change.kind === "deleted" && source(change.postId))
      )
        changed();
      else if (change.kind === "deleted" || change.kind === "edited")
        stale = true;
    },
  );
  function close() {
    thread = undefined;
    if (!subscribed) return;
    subscribed = false;
    unsubscribe();
  }
  return {
    close,
    retryMiss() {
      if (!valid || !stale || !subscribed) return false;
      stale = false;
      return true;
    },
    // Stop retaining the prepared replies as soon as the pane owns them or
    // either side loses observation during the team selection.
    holdThread(seed: StoredThreadSeed) {
      if (subscribed) thread = seed;
    },
    takeThread() {
      const current = subscribed && valid && !stale ? thread : undefined;
      close();
      return current;
    },
    take(): "invalid" | "ready" | "expired" {
      const active = subscribed;
      if (!thread) close();
      if (!valid) return "invalid";
      return active && !stale ? "ready" : "expired";
    },
  };
}

// The mounted directory can lag behind a committed departure. The queued
// selection checks membership again after preparing the saved window.
export async function readReturnAccess(
  connection: WorkspaceConnection,
  origin: PublishedReadingOrigin,
  scope: ChannelReturnScope,
  signal: AbortSignal,
) {
  const { channelId, teamId } = origin;
  let team: JoinedTeam | undefined;
  if (teamId !== scope.teamId) {
    const directory = await connection.readJoinedTeams();
    signal.throwIfAborted();
    if (!directory || directory.selectedTeam !== scope.teamId)
      return { kind: "failed" } as const;
    team = directory.teams.find(({ id }) => id === teamId);
    if (!team) return { kind: "unavailable" } as const;
  }
  const visit = await readVisitSidebar(
    connection,
    { teamId, channelId, userId: scope.userId },
    signal,
  );
  // Rejoining a team can publish membership before the first new sidebar.
  // Only a missing snapshot is a cache miss. An absent room is a refusal.
  if (team && "missingSidebar" in visit)
    return { kind: "missing", team } as const;
  if (visit.kind !== "ready") return visit;
  return { kind: "ready", sidebar: visit.sidebar, team } as const;
}

export async function savedLinkReturn(
  connection: WorkspaceConnection,
  origin: PublishedReadingOrigin,
  scope: ChannelReturnScope,
  collapsedThreads: boolean,
  signal: AbortSignal,
  retryMiss: () => boolean,
) {
  const { channelId, postId, rootId, teamId } = origin;
  const visit = await readReturnAccess(connection, origin, scope, signal);
  if (visit.kind !== "ready") return visit;
  const attempt = async () => {
    // Channel IDs belong to the account. Keep any known restriction for this
    // exact ID, including DMs shared across teams and channels moved between them.
    function select(window: LocalChannelWindow) {
      const current = scope.access.get(channelId);
      const hidden = new Map(current?.unavailablePosts);
      return restrictedPage(
        window,
        current?.cutoff ?? 0,
        (row) => current?.revoked || isPostHidden(hidden, row.id, row.rootId),
      );
    }
    const missing = { kind: "missing", team: visit.team } as const;
    const unavailable = { kind: "unavailable" } as const;
    const blocked = () => {
      const access = scope.access.get(channelId);
      return (
        access?.revoked ||
        access?.unavailablePosts?.has(postId) ||
        (rootId && access?.unavailablePosts?.has(rootId))
      );
    };
    if (blocked()) return unavailable;
    // Threads restores its own list. The underlying channel can be unrelated
    // and a saved timeline at the root is not required for this surface.
    let prepared: PreparedConversation | undefined;
    if (!origin.inbox) {
      const result = await prepareFocusedConversation(
        connection,
        { id: rootId ?? postId, channelId },
        collapsedThreads,
        signal,
        false,
        undefined,
        select,
        retryMiss,
      );
      if (blocked()) return unavailable;
      if (result.status === "offline") return missing;
      if (result.status !== "ready") return unavailable;
      const anchor = result.page.posts.find(
        (row) => row.id === result.anchorId && row.channelId === channelId,
      );
      if (!anchor || ((collapsedThreads || rootId) && anchor.rootId))
        return missing;
      prepared = result;
      if (!rootId)
        return { ...visit, post: anchor, prepared, seed: undefined } as const;
    }
    if (!rootId) return missing;

    const history = threadHistoryAccount(connection, teamId);
    const local = await history
      .readJumpWindow({ channelId, rootId, collapsedThreads }, signal, {
        id: postId,
        lookup: "return",
      })
      .catch(recoverThreadProbe);
    signal.throwIfAborted();
    if (
      blocked() ||
      local.kind === "unavailable" ||
      (prepared &&
        !select(prepared.page).posts.some((row) => row.id === rootId))
    )
      return unavailable;
    if (local.kind !== "ready") return missing;
    const { seed } = local;
    if (
      seed.replies.some(
        (row) => row.channelId !== channelId || row.rootId !== rootId,
      )
    )
      return unavailable;
    const post = threadJumpPost(seed, { channelId, rootId }, postId);
    if (!post) return missing;
    return {
      ...visit,
      post,
      prepared: prepared && { ...prepared, focusedReply: post },
      seed,
    } as const;
  };
  const saved = await attempt();
  signal.throwIfAborted();
  // A commit during the thread read can invalidate both windows. Retry the
  // pair once. Continued traffic is handled by the normal handoff checks.
  return rootId &&
    (saved.kind === "ready" || saved.kind === "missing") &&
    retryMiss()
    ? attempt()
    : saved;
}

// A background check can update the active page, but never selects a conversation.
export async function verifyChannelLink(
  connection: WorkspaceConnection,
  teamId: string,
  post: LocalPost,
  collapsedThreads: boolean,
  signal: AbortSignal,
  savedLatest: boolean,
) {
  try {
    // An offline jump supersedes the link. Verify the latest page on reconnect
    // without replacing the reader's current position.
    if (savedLatest) {
      const result = await connection.refreshChannelHistory(
        {
          kind: "latest",
          channelId: post.channelId,
          collapsedThreads,
          perPage: channelPageSize,
        },
        signal,
      );
      return result.kind === "applied" ? "verified" : undefined;
    }
    const result = await inspectPostTarget(
      connection,
      { kind: "post", id: post.id },
      teamId,
      signal,
    );
    signal.throwIfAborted();
    if (
      result.kind === "joinTeam" ||
      result.kind === "joinChannel" ||
      result.kind === "confirmPrivateChannel"
    )
      return "left";
    if (
      result.kind !== "ready" ||
      result.teamId !== teamId ||
      result.channelId !== post.channelId ||
      result.post.id !== post.id ||
      result.post.rootId !== post.rootId
    )
      return "unavailable";
    // Point reads only persist metadata. Let the usual history writer publish edits
    // in commit order so a newer live edit always wins.
    if (
      result.post.editAt > post.editAt ||
      result.post.message !== post.message
    ) {
      const refreshed = await connection.refreshChannelHistory(
        {
          kind: "focused",
          channelId: post.channelId,
          postId: post.id,
          collapsedThreads,
          ...(post.rootId && { parentId: post.rootId }),
        },
        signal,
      );
      if (refreshed.kind === "inaccessible") return "unavailable";
    }
    return "verified";
  } catch (error) {
    if (signal.aborted) return;
    const failure = workspaceFailure(error, "network");
    if (failure === "session" || failure === "unauthorized") return failure;
    if (failure === "forbidden") return savedLatest ? "left" : "unavailable";
  }
}
