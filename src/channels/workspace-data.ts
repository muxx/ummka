import { FetchError, ResponseError } from "../../vendor/mattermost/index.js";
import { directoryProblem } from "../mattermost/account-directory-error.ts";
import {
  eventProfileIds,
  isChannelSystemEvent,
} from "../mattermost/channel-event-details.ts";
import { isArchivedPostResponse } from "../mattermost/channel-post-event-history.ts";
import { directPartnerId } from "../mattermost/channel-profiles.ts";
import {
  type LiveHistoryAccess,
  type LocalChannelWindow,
  localHistoryWindowLimit,
} from "../mattermost/local-history.ts";
import {
  PostObservationSuperseded,
  retryPostObservation,
} from "../mattermost/message-anchors.ts";
import type { openAccountRestConnection } from "../mattermost/native-rest.ts";
import { channelUnreadCounts } from "../mattermost/sidebar-rows.ts";
import type { TeamSidebar } from "../mattermost/team-sidebar.ts";
import type { VisibleProfileQuery } from "../mattermost/visible-profiles.ts";
import type { WorkspacePreferences } from "../mattermost/workspace-preferences.ts";
import { readVisitedSpan } from "./timeline-window-span.ts";

type Connection = Awaited<ReturnType<typeof openAccountRestConnection>>;
type Failure = "network" | "storage" | "forbidden" | "unauthorized" | "session";
export type WorkspaceRead<T> = {
  value: T | null;
  status: "loading" | "refreshing" | "ready" | "offline" | Failure;
};
const localErrors = new Set([
  "history_storage_unavailable",
  "credential_storage_unavailable",
  "invalid_stored_credential",
  "invalid_directory",
  "invalid_history_request",
]);

function nativeFailureCode(error: unknown) {
  const native = error instanceof FetchError ? error.cause : error;
  return native instanceof TypeError ? native.cause : native;
}

export type HistoryPageFailure = "offline" | "server" | "unknown";

export function historyPageFailure(
  error: unknown,
  online: boolean | undefined,
): HistoryPageFailure {
  if (error instanceof ResponseError && error.response.status >= 500)
    return "server";
  const code = nativeFailureCode(error);
  if (typeof code === "string" && localErrors.has(code)) return "unknown";
  if (online === false || code === "network") return "offline";
  return "unknown";
}

export function temporaryHistoryFailure(error: unknown) {
  return (
    historyPageFailure(error, undefined) !== "unknown" ||
    (error instanceof ResponseError &&
      [408, 429].includes(error.response.status))
  );
}

export function collectionReadFailure(error: unknown) {
  const issue = workspaceFailure(error, "network");
  return issue === "network" && nativeFailureCode(error) !== "network"
    ? "unknown"
    : issue;
}

export function workspaceFailure(
  error: unknown,
  source: "storage" | "network",
): Failure {
  const issue = directoryProblem(error);
  if (typeof issue === "string") return issue;
  if (
    error instanceof ResponseError &&
    [403, 404].includes(error.response.status)
  )
    return "forbidden";
  const code = nativeFailureCode(error);
  if (typeof code === "string" && localErrors.has(code)) return "storage";
  return source;
}

export function mayKeepCache(failure: Failure) {
  return failure === "network" || failure === "storage";
}

// Each observer belongs to one account and route. A superseding screen aborts its own observer.
export async function observeWorkspaceRead<T, Confirmation = unknown>({
  signal,
  online,
  read,
  refresh,
  publish,
}: {
  signal: AbortSignal;
  online: boolean;
  read: () => Promise<T | null>;
  refresh: (signal: AbortSignal) => Promise<Confirmation>;
  publish: (state: WorkspaceRead<T>, confirmation?: Confirmation) => void;
}) {
  if (signal.aborted) return;
  let value: T | null = null;
  let source: "storage" | "network" = "storage";
  try {
    value = await read();
    if (signal.aborted) return;
    publish({ value, status: online ? "refreshing" : "offline" });
    if (!online || signal.aborted) return;
    source = "network";
    const confirmation = await refresh(signal);
    if (signal.aborted) return;
    source = "storage";
    // Even a superseded ticket can leave a newer snapshot published by another process.
    const current = await read();
    if (!signal.aborted)
      publish({ value: current, status: "ready" }, confirmation);
  } catch (error) {
    if (signal.aborted) return;
    const status = workspaceFailure(error, source);
    publish({ value: mayKeepCache(status) ? value : null, status });
  }
}

export function openingChannel(snapshot: TeamSidebar, locale: string) {
  const { channels } = snapshot.data;
  if (snapshot.selectedChannel) {
    const saved = channels.find(
      (channel) => channel.id === snapshot.selectedChannel,
    );
    if (saved) return saved;
  }
  const compare = new Intl.Collator(locale, { numeric: true }).compare;
  let first: (typeof channels)[number] | undefined;
  for (const channel of channels) {
    if (channel.deleteAt || (channel.kind !== "O" && channel.kind !== "P"))
      continue;
    if (channel.kind === "O" && channel.name === "town-square") return channel;
    if (!first || compare(channel.displayName, first.displayName) < 0)
      first = channel;
  }
  return first ?? null;
}

export function workspaceProfileQuery(
  userId: string,
  sidebar: TeamSidebar | null,
  policy: WorkspacePreferences | null,
  page: LocalChannelWindow | null,
  resultChannels?: ReadonlySet<string>,
): VisibleProfileQuery {
  const ids = new Set<string>([userId]),
    usernames = new Set<string>();
  for (const post of page?.posts ?? []) {
    for (const id of eventProfileIds(post)) ids.add(id);
    if (policy?.collapsedThreads && post.threadSummary?.replyCount)
      for (const id of post.threadSummary.participantIds?.slice(0, 3) ?? [])
        ids.add(id);
  }
  if (sidebar && policy)
    for (const channel of sidebar.data.channels) {
      if (channel.kind !== "D" && channel.kind !== "G") continue;
      const current = sidebar.selectedChannel === channel.id;
      const inView = current || resultChannels?.has(channel.id);
      if (channel.deleteAt && !inView) continue;
      const peer =
        channel.kind === "D" ? directPartnerId(channel.name, userId) : null;
      const { unread } = channelUnreadCounts(channel, policy.collapsedThreads);
      if (
        !inView &&
        !unread &&
        !(peer ? policy.directShown[peer] : policy.groupShown[channel.id])
      )
        continue;
      if (peer) ids.add(peer);
      if (channel.kind === "G")
        for (const name of channel.displayName.split(", "))
          if (name.trim()) usernames.add(name);
    }
  return { ids: [...ids], usernames: [...usernames] };
}

export const channelPageSize = 60;
type EventCountConnection = Pick<
  Connection,
  "refreshChannelHistory" | "readPostAnchor" | "subscribeToChannelHistory"
>;
type TimelineConnection = EventCountConnection &
  Pick<Connection, "readChannelWindow">;
export type RevisitedWindowObserver = {
  showSaved: (page: LocalChannelWindow) => void;
  restrict: (access: LiveHistoryAccess) => void;
};

// An unscoped refusal has no SQLite publication. Apply it only while a newer
// signed body has not already restored this post in the reader.
async function recheckEvent(
  connection: EventCountConnection,
  channelId: string,
  postId: string,
  signal: AbortSignal,
  restrict?: RevisitedWindowObserver["restrict"],
): Promise<"checked" | "verifyChannel"> {
  let confirmed = false;
  let started: number;
  const unsubscribe = connection.subscribeToChannelHistory(
    channelId,
    (_source, changes, _order, dispatch) => {
      if (dispatch !== undefined && dispatch < started) return;
      if (
        changes?.some(
          (change) =>
            change.kind === "save" &&
            !change.cachedProjection &&
            change.id === postId,
        )
      )
        confirmed = true;
    },
  );
  const hide = () => {
    if (!confirmed) restrict?.({ kind: "unavailable", postId });
  };
  try {
    const anchor = await retryPostObservation(() => {
      started = performance.now();
      confirmed = false;
      return connection.readPostAnchor(postId, signal);
    }, signal);
    signal.throwIfAborted();
    if (anchor.deleted) hide();
    return "checked";
  } catch (error) {
    signal.throwIfAborted();
    if (
      !(error instanceof ResponseError) ||
      ![403, 404].includes(error.response.status)
    )
      throw error;
    void error.response.body?.cancel().catch(() => {});
    // The account publishes a committed archive in SQLite observation order.
    if (isArchivedPostResponse(error)) return "checked";
    hide();
    return "verifyChannel";
  } finally {
    unsubscribe();
  }
}
// A previously confirmed window remains readable during a temporary refusal.
export async function refreshRevisitedHistory(
  connection: EventCountConnection,
  query: Parameters<TimelineConnection["refreshChannelHistory"]>[0],
  events: readonly string[],
  signal: AbortSignal,
  restrict?: RevisitedWindowObserver["restrict"],
) {
  const unconfirmed = new Set(events);
  try {
    const result = await connection.refreshChannelHistory(query, signal, (id) =>
      unconfirmed.delete(id),
    );
    signal.throwIfAborted();
    if (result.kind === "applied") {
      // Mattermost's before/after cursors exclude equal timestamps. Only a
      // confirmed count covers an event, even when its channel page succeeded.
      let confirmedChannel = false;
      for (const id of unconfirmed) {
        const status = await recheckEvent(
          connection,
          query.channelId,
          id,
          signal,
          restrict,
        );
        if (status === "verifyChannel" && !confirmedChannel) {
          const proof = await connection.refreshChannelHistory(
            {
              kind: "latest",
              channelId: query.channelId,
              collapsedThreads: query.collapsedThreads,
              perPage: 1,
            },
            signal,
          );
          signal.throwIfAborted();
          if (proof.kind !== "applied") return proof;
          if (proof.firstInaccessiblePostTime)
            restrict?.({
              kind: "cutoff",
              time: proof.firstInaccessiblePostTime,
            });
          confirmedChannel = true;
        }
      }
    }
    return result;
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof PostObservationSuperseded)
      return { kind: "superseded" } as const;
    if (!temporaryHistoryFailure(error)) throw error;
    if (error instanceof ResponseError)
      void error.response.body?.cancel().catch(() => {});
    return null;
  }
}
export function eventRootIds(rows: LocalChannelWindow["posts"]) {
  return rows
    .filter((post) => !post.rootId && isChannelSystemEvent(post.type))
    .map((post) => post.id);
}
export type EdgeResult =
  | { status: "ready"; page: LocalChannelWindow }
  | { status: "offline" | "unavailable" | "missing" | "superseded" }
  | { status: "inaccessible"; firstInaccessiblePostTime: number };

// Keep part of the old screen in the new window, allowing the scroller to anchor actual rows.
export async function readTimelineEdge(
  connection: TimelineConnection,
  channelId: string,
  collapsedThreads: boolean,
  current: LocalChannelWindow,
  direction: "older" | "newer",
  edgeId: string,
  online: boolean,
  signal: AbortSignal,
  observer?: RevisitedWindowObserver,
  visible: readonly string[] = [],
): Promise<EdgeResult> {
  signal.throwIfAborted();
  const gapIndex =
    direction === "older" && current.gapsBefore?.includes(edgeId)
      ? current.posts.findIndex((post) => post.id === edgeId)
      : -1;
  const gap = gapIndex >= 0;
  const edge = current[direction];
  const boundary = gap
    ? current.posts[gapIndex]
    : direction === "older"
      ? current.posts.at(-1)
      : current.posts[0];
  if (!boundary || (!gap && (edge.kind !== "more" || edge.postId !== edgeId)))
    return { status: "unavailable" };
  const scope = { channelId, collapsedThreads };
  // The pane can show more than twenty short messages. Keep the whole
  // visible span on the existing side, leaving room for at least one new post.
  const reading = new Set(visible);
  let overlap = Math.max(
    20,
    Math.min(
      current.posts.length - 1,
      localHistoryWindowLimit - channelPageSize - 1,
    ),
  );
  for (const [index, post] of current.posts.entries()) {
    if (reading.has(post.id))
      overlap = Math.max(
        overlap,
        direction === "older" ? current.posts.length - 1 - index : index,
      );
  }
  overlap = Math.min(overlap, localHistoryWindowLimit - 2);
  const advance = Math.min(
    channelPageSize,
    localHistoryWindowLimit - 1 - overlap,
  );
  const query = {
    ...scope,
    kind: "around" as const,
    postId: boundary.id,
    newer: direction === "newer" ? advance : overlap,
    older: direction === "older" ? advance : overlap,
  };
  const anchorIndex = (page: LocalChannelWindow | null) =>
    page?.posts.findIndex(
      (p) => p.id === boundary.id && p.channelId === channelId,
    ) ?? -1;
  const known = gap ? new Set(current.posts.map((post) => post.id)) : undefined;
  const advanced = (page: LocalChannelWindow | null) => {
    const index = anchorIndex(page);
    if (!page || index < 0) return false;
    if (known) {
      // Only connected rows prove progress. A retained lower block can already
      // be visible below a marked gap, and tied posts can move above our anchor.
      const gaps = new Set(page.gapsBefore);
      let start = index,
        end = index;
      while (start > 0 && !gaps.has(page.posts[start - 1].id)) start--;
      while (end + 1 < page.posts.length && !gaps.has(page.posts[end].id))
        end++;
      const lower = current.posts[gapIndex + 1]?.id;
      return page.posts
        .slice(start, end + 1)
        .some(
          (post) =>
            post.id === lower ||
            (!known.has(post.id) && post.createAt <= boundary.createAt),
        );
    }
    return (
      page[direction].kind === "end" ||
      (direction === "older" ? index < page.posts.length - 1 : index > 0)
    );
  };
  const cached = await connection.readChannelWindow(query);
  signal.throwIfAborted();
  const saved =
    cached && advanced(cached)
      ? await readVisitedSpan(connection, scope, cached, current, signal)
      : null;
  // A socket notice can precede its confirmed count. Recheck the newly
  // entered part of an event window in one ordinary channel page request.
  let events: string[] = [];
  if (saved) {
    const index = anchorIndex(saved);
    const entered =
      direction === "older"
        ? saved.posts.slice(index + 1)
        : saved.posts.slice(0, index);
    events = eventRootIds(entered.filter((post) => !known?.has(post.id)));
    if (!online || !events.length) return { status: "ready", page: saved };
    observer?.showSaved(saved);
  }
  if (!online) return { status: "offline" };
  // The missing row can share the boundary timestamp even if the visible row below does not.
  const upperTies: string[] = [];
  let before: string | undefined;
  if (gap) {
    const gaps = new Set(current.gapsBefore);
    for (let i = gapIndex; i >= 0; i--) {
      const row = current.posts[i];
      if (row.createAt > boundary.createAt) {
        before = row.id;
        break;
      }
      if (i !== gapIndex && gaps.has(row.id)) break;
      upperTies.push(row.id);
    }
  }
  const request = gap
    ? {
        ...scope,
        kind: "gap" as const,
        postId: boundary.id,
        createAt: boundary.createAt,
        upperTies,
        before,
      }
    : {
        ...scope,
        kind: direction === "older" ? ("before" as const) : ("after" as const),
        postId: boundary.id,
        perPage: channelPageSize,
      };
  const write = saved
    ? await refreshRevisitedHistory(
        connection,
        request,
        events,
        signal,
        observer?.restrict,
      )
    : await connection.refreshChannelHistory(request, signal);
  signal.throwIfAborted();
  if (!saved && write?.kind === "superseded") return { status: "superseded" };
  if (write?.kind === "inaccessible")
    return {
      status: "inaccessible",
      firstInaccessiblePostTime: write.firstInaccessiblePostTime,
    };
  const published = await connection.readChannelWindow(query);
  signal.throwIfAborted();
  if (anchorIndex(published) === -1) return { status: "missing" };
  if (!published || (!gap && !advanced(published)))
    return { status: "unavailable" };
  const page = await readVisitedSpan(
    connection,
    scope,
    published,
    current,
    signal,
  );
  return !gap || advanced(page)
    ? { status: "ready", page }
    : { status: "unavailable" };
}
