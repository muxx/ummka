import { ResponseError } from "../../vendor/mattermost/index.js";
import type {
  LiveHistoryAccess,
  LocalPost,
  LocalThreadWindow,
  ThreadWindowQuery,
} from "../mattermost/local-history.ts";
import { localThreadWindowLimit } from "../mattermost/local-history.ts";
import { PostObservationSuperseded } from "../mattermost/message-anchors.ts";
import { isMattermostId } from "../mattermost/model-fields.ts";
import { hasOpeningQuotes } from "../mattermost/saved-permalink-quotes.ts";
import {
  hasNewThreadUnread,
  type ThreadOpeningMark,
  type ThreadReadingPlace,
} from "./thread-inbox.ts";
import { compareReplies, linkedReplyFallback } from "./thread-page-policy.ts";
import {
  type ThreadPage,
  type ThreadViewPageRequest,
  threadHistorySeed,
} from "./thread-reply-window.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";

type Reader = Pick<
  WorkspaceConnection,
  | "prepareOpeningPosts"
  | "readThreadWindow"
  | "readThreadPage"
  | "readPostAnchor"
  | "readPostDestination"
>;
export type ThreadAddress = Pick<
  ThreadWindowQuery,
  "teamId" | "channelId" | "rootId" | "collapsedThreads"
>;
export type SavedThread = Extract<LocalThreadWindow, { kind: "ready" }>;

type WindowReader = Pick<Reader, "readThreadWindow" | "prepareOpeningPosts">;

async function prepareThreadWindow(
  account: WindowReader,
  window: SavedThread,
  signal: AbortSignal,
  isCurrent: () => boolean,
) {
  signal?.throwIfAborted();
  const posts = [window.root, ...window.replies];
  if (!hasOpeningQuotes(posts)) return window;
  const [root, ...replies] = await account.prepareOpeningPosts(
    posts,
    signal,
    isCurrent,
  );
  signal?.throwIfAborted();
  return { ...window, root, replies };
}

export function savedThreadSeed(
  connection: Pick<Reader, "readThreadWindow">,
  address: ThreadAddress,
  snapshot: SavedThread,
  opensAtEnd = false,
) {
  return threadHistorySeed(
    snapshot,
    (direction, cursor, signal) =>
      connection.readThreadWindow(
        {
          ...address,
          position: { kind: direction === "up" ? "before" : "after", cursor },
          limit: localThreadWindowLimit,
        },
        { signal },
      ),
    opensAtEnd,
  );
}

export type ThreadOpeningResult =
  | {
      result: Awaited<ReturnType<typeof readSavedThread>>;
      confirmedMark?: ThreadOpeningMark;
      updatedRoot?: LocalPost;
    }
  | { error: unknown };

// A channel cutoff covers all its threads. An exact body denial may refer to
// a reply we have not read yet, so only a different thread cutoff is irrelevant.
export function affectsThreadAccess(
  rootId: string,
  access: readonly LiveHistoryAccess[] | undefined,
) {
  return (
    access?.some(
      (rule) =>
        rule.kind !== "cutoff" || !rule.rootId || rule.rootId === rootId,
    ) ?? false
  );
}

export function savedThreadPosition(
  place: ThreadReadingPlace | undefined,
  mark: ThreadOpeningMark | undefined,
  confirmed: boolean,
) {
  return {
    place: confirmed && hasNewThreadUnread(place, mark) ? undefined : place,
    lastViewedAt: mark?.unreadReplies ? mark.lastViewedAt : undefined,
  };
}

export async function readSavedThread(
  account: Reader,
  address: ThreadAddress,
  retained: ThreadReadingPlace | undefined,
  target: Pick<LocalPost, "id" | "createAt"> | undefined,
  mark: ThreadOpeningMark | undefined,
  signal: AbortSignal,
  phase: "prepare" | "open" = "open",
  confirmed = true,
  removedDuringOpen?: ReadonlySet<string>,
  snapshotSuperseded?: (snapshot?: LocalThreadWindow) => boolean,
) {
  let rechecked = false;
  async function read(
    position: ThreadWindowQuery["position"],
    purpose?: "place" | "context",
  ) {
    signal.throwIfAborted();
    const query = { ...address, position, limit: localThreadWindowLimit };
    async function readWindow() {
      const window = await account.readThreadWindow(query, { signal });
      signal.throwIfAborted();
      if (window.kind !== "ready") return window;
      // The focused snapshot can expire while its quote is being read.
      // The visit itself remains live for the read around the sort cursor.
      const current = () =>
        !snapshotSuperseded?.(window) &&
        !(
          target &&
          position.kind === "around" &&
          removedDuringOpen?.has(target.id)
        );
      if (!current()) return window;
      const selected = removedDuringOpen?.size
        ? {
            ...window,
            replies: window.replies.filter(
              (row) => !removedDuringOpen.has(row.id),
            ),
          }
        : window;
      return prepareThreadWindow(account, selected, signal, current);
    }
    const result = await readWindow();
    signal.throwIfAborted();
    if (
      result.kind !== "unavailable" ||
      result.reason === "deleted" ||
      position.kind === "aroundCursor" ||
      (result.reason === "reply" &&
        (purpose === "place" ||
          (target && removedDuringOpen?.has(target.id)))) ||
      purpose === "context" ||
      phase === "prepare" ||
      snapshotSuperseded?.() ||
      rechecked ||
      navigator.onLine === false
    )
      return result;
    rechecked = true;
    // Keep a saved denial in force until new signed observations establish an
    // accessible body and a locally readable window for this visit.
    const id = position.kind === "around" ? position.postId : address.rootId;
    try {
      if (result.reason === "team" || result.reason === "channel") {
        const destination = await account.readPostDestination(id, signal);
        if (
          !destination.channel.joined ||
          destination.channel.id !== address.channelId ||
          (destination.team &&
            (!destination.team.joined ||
              destination.team.id !== address.teamId))
        )
          return result;
      }
      const anchor = await account.readPostAnchor(id, signal);
      if (
        !anchor.post ||
        anchor.channelId !== address.channelId ||
        (anchor.post.rootId ?? anchor.post.id) !== address.rootId
      )
        return result;
      const cursor =
        id !== address.rootId
          ? { id, createAt: anchor.post.createAt }
          : undefined;
      await account.readThreadPage(
        { ...address, direction: "up", cursor },
        signal,
      );
      signal.throwIfAborted();
      return await readWindow();
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof ResponseError) {
        await error.response.body?.cancel().catch(() => {});
        if (error.response.status === 403 || error.response.status === 404)
          return result;
      }
      throw error;
    }
  }
  if (target) {
    if (!removedDuringOpen?.has(target.id)) {
      const snapshot = await read({ kind: "around", postId: target.id });
      if (
        snapshot.kind === "missing" &&
        !removedDuringOpen?.has(target.id) &&
        !snapshotSuperseded?.()
      ) {
        // A signed reply body can precede its first window. The latest local
        // interval supplies context only, never a continuation for that body.
        return {
          snapshot,
          readContext: async () => {
            const earlier = await read({ kind: "latest" }, "context");
            if (earlier.kind === "unavailable") return earlier;
            if (
              earlier.kind === "ready" &&
              !removedDuringOpen?.has(target.id) &&
              earlier.root.id === address.rootId &&
              earlier.root.channelId === address.channelId &&
              earlier.root.rootId === null &&
              earlier.replies.length &&
              earlier.replies.every(
                (row) =>
                  row.rootId === address.rootId &&
                  row.channelId === address.channelId &&
                  row.id !== target.id &&
                  compareReplies(row, target) < 0,
              )
            )
              return earlier;
            return snapshot;
          },
        };
      }
      if (
        !removedDuringOpen?.has(target.id) ||
        (snapshot.kind === "unavailable" && snapshot.reason !== "reply")
      )
        return { snapshot };
    }
    // A deleted reply still identifies its position in a certified interval.
    const snapshot = await read({
      kind: "aroundCursor",
      cursor: { id: target.id, createAt: target.createAt },
    });
    if (snapshot.kind !== "missing") return { snapshot };
    retained = undefined;
  }
  const { place, lastViewedAt } = savedThreadPosition(
    retained,
    mark,
    confirmed,
  );
  if (place?.pendingUnread)
    return {
      snapshot: await read(
        lastViewedAt === undefined
          ? { kind: "latest" }
          : { kind: "unread", lastViewedAt },
      ),
      place,
    };
  if (place?.atEnd) return { snapshot: await read({ kind: "latest" }), place };
  if (place) {
    for (const id of [place.id, place.nextId, place.previousId]) {
      if (!id) continue;
      const snapshot = await read({ kind: "around", postId: id }, "place");
      if (snapshot.kind === "unavailable" && snapshot.reason !== "reply")
        return { snapshot };
      if (snapshot.kind === "ready")
        return {
          snapshot,
          place: {
            ...place,
            ...(place.id
              ? {
                  id,
                  focus:
                    id === place.id ? place.focus : { kind: "feed" as const },
                }
              : { nextId: id }),
          },
        };
    }
    if (!place.id) return { snapshot: await read({ kind: "latest" }), place };
  }
  return {
    snapshot: await read(
      lastViewedAt === undefined
        ? { kind: "latest" }
        : { kind: "unread", lastViewedAt },
    ),
  };
}

// Each UI page is signed by Mattermost and committed by the account bridge.
// Only bodies from the subsequent visible local window enter the discussion.
export function threadHistoryAccount(
  connection: Pick<
    WorkspaceConnection,
    | "readThreadPage"
    | "prepareOpeningPosts"
    | "readThreadWindow"
    | "readSavedProfiles"
    | "lifetime"
    | "completeThreadHistory"
  >,
  teamId: string,
) {
  let filling = false;
  type ProjectionPlace = ThreadReadingPlace & {
    visibleCount?: number;
    visibleFrom?: Pick<LocalPost, "id" | "createAt">;
    visibleThrough?: Pick<LocalPost, "id" | "createAt">;
  };
  let currentPlace: (() => ProjectionPlace | null | undefined) | undefined;
  return {
    observeReadingPlace(read: NonNullable<typeof currentPlace>) {
      currentPlace = read;
      return () => {
        if (currentPlace === read) currentPlace = undefined;
      };
    },
    lifetime: connection.lifetime,
    readSavedProfiles: connection.readSavedProfiles,
    prepareOpeningPosts: connection.prepareOpeningPosts,
    async readJumpWindow(
      address: Omit<ThreadAddress, "teamId">,
      signal: AbortSignal,
      target?: LocalPost,
    ) {
      const scope = { ...address, teamId };
      const read = (position: ThreadWindowQuery["position"]) =>
        connection.readThreadWindow(
          { ...scope, position, limit: localThreadWindowLimit },
          { signal },
        );
      // Around the root selects the tail in SQLite. A zero boundary
      // selects the interval starting at the first reply.
      const start = target?.id === address.rootId;
      const position: ThreadWindowQuery["position"] = start
        ? { kind: "unread", lastViewedAt: 0 }
        : target
          ? { kind: "around", postId: target.id }
          : { kind: "latest", includeOpen: true };
      let snapshot = await read(position);
      signal.throwIfAborted();
      if (target && snapshot.kind === "missing") {
        // A signed post alone does not establish a continuous interval.
        const cursor = { id: target.id, createAt: target.createAt };
        const pages = start
          ? [
              await connection.readThreadPage(
                { ...address, direction: "down" },
                signal,
              ),
            ]
          : await Promise.all(
              (["up", "down"] as const).map((direction) =>
                connection.readThreadPage(
                  { ...address, direction, cursor },
                  signal,
                ),
              ),
            );
        signal.throwIfAborted();
        if (pages.some((page) => page.kind !== "page"))
          return { kind: "unavailable" as const, reason: "reply" as const };
        snapshot = await read(position);
        signal.throwIfAborted();
        // Another observation may have superseded a page. A remote
        // continuation still at the requested cursor has not advanced.
        if (!start && snapshot.kind === "ready") {
          for (const [index, edge] of [snapshot.up, snapshot.down].entries()) {
            const page = pages[index];
            if (
              edge.kind === "remote" &&
              edge.cursor.id === target.id &&
              page.kind === "page" &&
              page.replies.length
            )
              return { kind: "missing" as const };
          }
        }
      }
      if (snapshot.kind !== "ready") return snapshot;
      const prepared = await prepareThreadWindow(
        connection,
        snapshot,
        signal,
        () => !signal.aborted,
      );
      return {
        kind: "ready" as const,
        seed: savedThreadSeed(connection, scope, prepared),
      };
    },
    async readThreadPage(
      { verifyTail, linkedCursor, prefix, ...query }: ThreadViewPageRequest,
      signal?: AbortSignal,
      keepPlace: boolean | "openingUnread" = false,
    ): Promise<ThreadPage> {
      const page = await connection.readThreadPage(query, signal);
      if (page.kind !== "page") return page;
      const freshTail =
        (query.direction === "up" && !query.cursor && !query.fromCreateAt) ||
        (query.direction === "down" && !page.next);
      if (!filling) {
        filling = true;
        const { channelId, rootId, collapsedThreads } = query;
        void connection
          .completeThreadHistory(
            { teamId, channelId, rootId, collapsedThreads },
            !freshTail,
          )
          .catch(() => {
            filling = false;
          });
      }
      const signed = page;
      const emptyTail = !signed.next && !signed.replies.length;
      const signedReplyIds = new Set(page.replies.map((row) => row.id));
      const middle = page.replies[Math.floor(page.replies.length / 2)];
      const pagingPosition = query.cursor && {
        kind: "aroundCursor" as const,
        cursor: { id: query.cursor.id, createAt: query.cursor.createAt },
      };
      function requestPosition(): ThreadWindowQuery["position"] {
        // A tail check uses the cursor only for sorting. It can disappear
        // before the signed page is projected through SQLite.
        if (verifyTail && signed.next)
          return { kind: "around", postId: signed.next.id };
        if (verifyTail || (query.direction === "down" && emptyTail))
          return { kind: "latest" };
        if (pagingPosition) return pagingPosition;
        if (query.fromCreateAt)
          return {
            kind: "unread",
            lastViewedAt:
              query.fromCreateAt - (query.direction === "up" ? 1 : 0),
          };
        return query.direction === "up"
          ? { kind: "latest" }
          : { kind: "unread", lastViewedAt: 0 };
      }
      let position: ThreadWindowQuery["position"] = middle
        ? { kind: "around", postId: middle.id }
        : requestPosition();
      const address = {
        teamId,
        channelId: query.channelId,
        rootId: query.rootId,
        collapsedThreads: query.collapsedThreads,
      };
      const readWindow = (
        position: ThreadWindowQuery["position"],
        limit = localThreadWindowLimit,
      ) =>
        connection.readThreadWindow(
          {
            ...address,
            position,
            limit,
          },
          { signal },
        );
      const continuation =
        signed.replies.length && !verifyTail
          ? pagingPosition?.cursor
          : undefined;
      const refused = new Set<string>();
      let projectedStart: readonly LocalPost[] | undefined;
      async function readProjection() {
        projectedStart = prefix?.startReplies();
        const candidate = await readWindow(position);
        // Only a refusal of the request cursor can restrict that edge. A page
        // member used for centering can disappear after the signed commit.
        if (
          middle &&
          !refused.has(middle.id) &&
          middle.id !== query.cursor?.id &&
          (candidate.kind === "missing" ||
            (candidate.kind === "unavailable" && candidate.reason === "reply"))
        ) {
          refused.add(middle.id);
          position = requestPosition();
          signal?.throwIfAborted();
          return readWindow(position);
        }
        return candidate;
      }
      let checking = prefix?.checkingStart();
      let snapshot = await readProjection();
      // An unread tail can commit as a separate interval before its older
      // neighbour. Let that read finish first. If still detached, pull the
      // same upper edge the pane would immediately request on intersection.
      // Only a new SQLite snapshot may certify adjacency, never timestamps.
      function detachedStart(
        window: LocalThreadWindow,
        last: NonNullable<ThreadViewPageRequest["cursor"]>,
      ) {
        if (
          window.kind !== "ready" ||
          (window.up.kind !== "remote" && window.up.kind !== "time") ||
          // Even a full first unread page shares the older time check.
          (window.up.kind === "remote" && window.down.kind !== "end") ||
          !window.replies.length ||
          compareReplies(last, window.replies[0]) >= 0
        )
          return;
        return window.up;
      }
      if (prefix && detachedStart(snapshot, prefix.last)) {
        // Retry replaces the failed request, including while SQLite is
        // preparing this snapshot. Follow the active check, not the first one.
        checking ??= prefix.checkingStart();
        while (checking && detachedStart(snapshot, prefix.last)) {
          await checking;
          signal?.throwIfAborted();
          snapshot = await readProjection();
          const active = prefix.checkingStart();
          if (active === checking) break;
          checking = active;
        }
        const edge = detachedStart(snapshot, prefix.last);
        // A time edge belongs to the paired unread query. It already has
        // an owner (and its own retry if that check failed).
        if (edge?.kind === "remote") {
          signal?.throwIfAborted();
          const older = await connection.readThreadPage(
            {
              channelId: query.channelId,
              rootId: query.rootId,
              collapsedThreads: query.collapsedThreads,
              direction: "up",
              cursor: edge.cursor,
            },
            signal,
          );
          signal?.throwIfAborted();
          if (older.kind !== "page") return older;
          snapshot = await readProjection();
        }
      }
      let checkedLatest = position.kind === "latest";
      const invalidated = new Set<string>();
      const link = linkedCursor ? query.cursor : undefined;
      function lookup(): ThreadWindowQuery["position"] | undefined {
        if (
          !keepPlace ||
          snapshot.kind !== "ready" ||
          linkedReplyFallback(snapshot, link, emptyTail)
        )
          return;
        const place = currentPlace?.();
        if (!place || (keepPlace === "openingUnread" && place.pendingUnread))
          return;
        if (place.atEnd) {
          if (
            !linkedCursor &&
            (keepPlace === "openingUnread" || snapshot.down.kind === "local") &&
            !checkedLatest &&
            snapshot.down.kind !== "end"
          )
            return { kind: "latest" };
          // Follow the new end. Retain the viewport depth without walking
          // through all replies added since a stale visit.
          if (
            place.visibleCount !== undefined &&
            snapshot.replies.length < place.visibleCount &&
            snapshot.up.kind === "local" &&
            !invalidated.has(snapshot.up.cursor.id)
          )
            return { kind: "before", cursor: snapshot.up.cursor };
          return;
        }
        const id = [place.id, place.nextId, place.previousId].find(
          (id) =>
            id && id !== query.rootId && isMattermostId(id) && !refused.has(id),
        );
        if (!id) return;
        const anchor = snapshot.replies.findIndex((row) => row.id === id);
        if (anchor < 0) {
          if (!linkedCursor) return { kind: "around", postId: id };
          // Follow only connected local slices, stopping at the first
          // visible reply even when it has since been deleted.
          if (
            place.visibleFrom &&
            snapshot.up.kind === "local" &&
            !invalidated.has(snapshot.up.cursor.id) &&
            compareReplies(snapshot.up.cursor, place.visibleFrom) > 0
          )
            return { kind: "before", cursor: snapshot.up.cursor };
          return;
        }
        // One projection can be shorter than the visible range. Follow only
        // confirmed local continuations, without replacing the anchor.
        if (
          place.visibleThrough &&
          place.visibleCount !== undefined &&
          snapshot.replies.length - anchor < place.visibleCount &&
          id === place.id &&
          snapshot.down.kind === "local" &&
          !invalidated.has(snapshot.down.cursor.id) &&
          compareReplies(snapshot.down.cursor, place.visibleThrough) < 0
        )
          return { kind: "after", cursor: snapshot.down.cursor };
      }
      async function recheckStart() {
        snapshot = await readProjection();
        checkedLatest = position.kind === "latest";
        return project();
      }
      function recheckPlace() {
        // A retry can commit a joined window while the detached page
        // prepares authors or quotes. Reproject that page locally.
        if (
          prefix &&
          prefix.startReplies() !== projectedStart &&
          detachedStart(snapshot, prefix.last)
        )
          return recheckStart();
        const next = lookup();
        return next ? project(next) : undefined;
      }
      async function recheckAccess() {
        const position = requestPosition();
        snapshot = await readWindow(position);
        checkedLatest = position.kind === "latest";
        return project();
      }
      async function project(next = lookup()): Promise<ThreadPage> {
        while (next) {
          signal?.throwIfAborted();
          let candidate = await readWindow(next);
          if (next.kind === "after" || next.kind === "before") {
            const older = next.kind === "before";
            const edge =
              candidate.kind === "ready"
                ? older
                  ? candidate.up
                  : candidate.down
                : undefined;
            // A join can disappear between two local reads. Recheck the
            // committed range, never the network request or the same join.
            if (
              candidate.kind === "missing" ||
              (candidate.kind === "unavailable" &&
                candidate.reason === "reply") ||
              (edge?.kind === "local" &&
                (older
                  ? compareReplies(next.cursor, edge.cursor)
                  : compareReplies(edge.cursor, next.cursor)) <= 0)
            ) {
              invalidated.add(next.cursor.id);
              return recheckAccess();
            }
            if (candidate.kind === "ready" && snapshot.kind === "ready") {
              candidate = older
                ? {
                    ...candidate,
                    down: snapshot.down,
                    replies: [...candidate.replies, ...snapshot.replies],
                  }
                : {
                    ...candidate,
                    up: snapshot.up,
                    replies: [...snapshot.replies, ...candidate.replies],
                  };
            }
          } else checkedLatest = next.kind === "latest";
          if (next.kind === "around") {
            const id = next.postId;
            if (
              candidate.kind !== "ready" ||
              !candidate.replies.some((row) => row.id === id)
            )
              refused.add(id);
          }
          if (
            checkedLatest ||
            candidate.kind === "ready" ||
            (candidate.kind === "unavailable" && candidate.reason !== "reply")
          )
            snapshot = candidate;
          next = lookup();
        }
        signal?.throwIfAborted();
        const fallback = linkedReplyFallback(snapshot, link, emptyTail);
        if (fallback) {
          const linked = await readWindow({
            kind: "around",
            postId: fallback.link.id,
          });
          signal?.throwIfAborted();
          if (linked.kind === "missing") {
            if (fallback.kind === "retry")
              throw new PostObservationSuperseded();
            return {
              ...signed,
              signedReplyIds,
              ...(fallback.verify && { verifyLinkedFrom: fallback.link }),
              recheckAccess,
              root: { ...signed.root, storedBody: fallback.root },
            };
          }
          snapshot = linked;
          if (
            linked.kind === "ready" &&
            !linkedReplyFallback(linked, link, emptyTail)
          )
            return project();
        }
        // A newer page can remove the member used to locate this interval.
        // Acquire a fresh page before trusting its continuation or its end.
        if (
          verifyTail &&
          (snapshot.kind === "missing" ||
            (snapshot.kind === "unavailable" && snapshot.reason === "reply"))
        )
          throw new PostObservationSuperseded();
        if (snapshot.kind === "unavailable") {
          if (snapshot.reason !== "reply")
            return { kind: "unavailable", reason: snapshot.reason };
          const cursor = query.cursor;
          if (!cursor)
            throw new TypeError(
              "SQLite refused a reply without a reply anchor.",
            );
          return {
            kind: "unavailable",
            reason: "reply",
            cursor: { id: cursor.id, createAt: cursor.createAt },
          };
        }
        if (snapshot.kind !== "ready")
          throw new Error("Committed thread window is no longer available.");
        if (continuation && middle?.id !== continuation.id) {
          const access = await readWindow(
            linkedCursor
              ? { kind: "around", postId: continuation.id }
              : { kind: "aroundCursor", cursor: continuation },
            1,
          );
          signal?.throwIfAborted();
          if (access.kind === "unavailable")
            return access.reason === "reply"
              ? { ...access, cursor: continuation }
              : { kind: "unavailable", reason: access.reason };
          const moved = lookup();
          if (moved) return project(moved);
        }
        const selected = snapshot;
        // A concurrent head probe can split the saved interval after our
        // signed read. A remote gap inside that same page invalidates the
        // observation. Let the reader recheck it before publishing the gap.
        const edge = selected.down;
        if (
          freshTail &&
          edge.kind === "remote" &&
          signedReplyIds.has(edge.cursor.id) &&
          signed.replies.some((row) => compareReplies(row, edge.cursor) > 0)
        )
          throw new PostObservationSuperseded();
        const bodies = new Map(selected.replies.map((row) => [row.id, row]));
        return {
          ...signed,
          signedReplyIds,
          continuation,
          recheckPlace,
          recheckAccess,
          stored: savedThreadSeed(connection, address, selected),
          root: { ...signed.root, storedBody: selected.root },
          replies: signed.replies.flatMap((row) => {
            const body = bodies.get(row.id);
            return body ? [{ ...row, storedBody: body }] : [];
          }),
        };
      }
      return project();
    },
  };
}
