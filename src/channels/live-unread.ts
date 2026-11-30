import type { ChannelPostChange } from "../mattermost/account-channel-events.ts";
import type {
  LiveHistoryAccess,
  LocalPost,
} from "../mattermost/local-history.ts";

type PostStamp = Pick<LocalPost, "createAt" | "rootId">;
type Snapshot = {
  boundary: ReadonlyMap<string, PostStamp>;
  fresh: ReadonlyMap<string, PostStamp>;
};
const empty: Snapshot = { boundary: new Map(), fresh: new Map() };

export type LiveUnread = ReturnType<typeof createLiveUnread>;
type ReadingPosition = "away" | "following" | "inactive";

export function createLiveUnread() {
  let state = empty;
  let atEnd = true;
  let endVisits = 0;
  let knownTail = 0;
  const observed = new Set<string>();
  // Keep the confirmed page order, including posts still awaiting an address.
  const episodePosts = new Map<string, PostStamp>();
  const unavailable = new Set<string>();
  let cutoff = 0;
  const listeners = new Set<() => void>();
  function publish(next: Snapshot) {
    state = next;
    for (const listener of listeners) listener();
  }

  function dismissJump(fresh = state.fresh) {
    if (!state.fresh.size) return;
    const remaining = new Map(
      [...state.fresh].filter(([id]) => !fresh.has(id)),
    );
    if (remaining.size !== state.fresh.size)
      publish({ ...state, fresh: remaining });
  }
  function finishReading() {
    atEnd = true;
    endVisits++;
    for (const id of episodePosts.keys()) observed.add(id);
    episodePosts.clear();
  }
  function readable(id: string, { createAt, rootId }: PostStamp) {
    return (
      createAt > cutoff &&
      !unavailable.has(id) &&
      (!rootId || !unavailable.has(rootId))
    );
  }

  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    afterReading() {
      const visit = endVisits;
      return (position: ReadingPosition): ReadingPosition =>
        position === "away" && visit !== endVisits ? "inactive" : position;
    },
    restrict(access: LiveHistoryAccess) {
      if (access.kind === "cutoff") cutoff = Math.max(cutoff, access.time);
      else unavailable.add(access.postId);
      for (const [id, post] of episodePosts)
        if (!readable(id, post)) episodePosts.delete(id);
      const boundary = new Map(
        [...state.boundary].filter(([id, post]) => readable(id, post)),
      );
      if (boundary.size === state.boundary.size) return;
      publish({
        boundary,
        fresh: new Map([...state.fresh].filter(([id]) => boundary.has(id))),
      });
    },
    record(
      source: readonly ChannelPostChange[] | "signed-latest",
      received: readonly Pick<
        LocalPost,
        "id" | "userId" | "createAt" | "rootId"
      >[],
      before: readonly Pick<LocalPost, "id" | "createAt">[],
      userId: string,
      position: ReadingPosition,
      latest: boolean,
    ) {
      const readingAway = position === "away";
      const addresses = source === "signed-latest" ? [] : source;
      const removed = new Set(
        addresses
          .filter((row) => row.kind === "deleted")
          .map((row) => row.postId),
      );
      const wasRemoved = (id: string, { rootId }: PostStamp) =>
        removed.has(id) || (rootId !== null && removed.has(rootId));
      const created = new Map(
        addresses
          .filter((row) => row.kind === "created")
          .map((row) => [row.postId, row.rootId]),
      );
      for (const row of before) {
        observed.add(row.id);
        if (latest) knownTail = Math.max(knownTail, row.createAt);
      }
      if (source === "signed-latest" && latest && position === "following")
        for (const row of received) observed.add(row.id);
      if (removed.size)
        for (const [id, post] of episodePosts)
          if (wasRemoved(id, post)) episodePosts.delete(id);
      const awaitingAddress = (id: string) =>
        episodePosts.has(id) && !state.boundary.has(id);
      type Received = (typeof received)[number];
      const eligible = (row: Received) =>
        readingAway &&
        !wasRemoved(row.id, row) &&
        readable(row.id, row) &&
        (awaitingAddress(row.id) ||
          (!observed.has(row.id) && row.createAt >= knownTail));
      const firstAddress = received.findIndex(
        (row) => created.has(row.id) && eligible(row),
      );
      const hasLatestTail =
        latest && (source === "signed-latest" || created.size > 0);
      const incoming = new Map<string, PostStamp>();
      const pageIds = new Set(received.map(({ id }) => id));
      for (const [id, stamp] of episodePosts) {
        if (!awaitingAddress(id) || !created.has(id) || pageIds.has(id))
          continue;
        observed.add(id);
        // A signed address can arrive after its already committed row leaves
        // the latest page. The saved stamp supplies its author check and order.
        if (
          readingAway &&
          stamp.rootId === created.get(id) &&
          readable(id, stamp)
        )
          incoming.set(id, stamp);
        else episodePosts.delete(id);
      }
      for (const [index, row] of received.entries()) {
        const foreign = row.userId !== userId && eligible(row);
        const { id, rootId, createAt } = row;
        if (created.has(row.id)) {
          observed.add(id);
          if (foreign) {
            const stamp = { rootId, createAt };
            episodePosts.set(id, stamp);
            incoming.set(id, stamp);
          } else if (awaitingAddress(id)) episodePosts.delete(id);
        } else if (
          foreign &&
          ((firstAddress >= 0 && index > firstAddress) ||
            (hasLatestTail && createAt >= knownTail))
        ) {
          // A signed refresh can commit the new tail before its posted notices.
          // Keep the candidates until their own notices confirm the episode.
          episodePosts.set(id, { rootId, createAt });
        }
      }
      const boundary = new Map(state.boundary);
      const fresh = new Map(state.fresh);
      let changed = false;
      if (removed.size)
        for (const [id, post] of boundary) {
          if (!wasRemoved(id, post)) continue;
          boundary.delete(id);
          fresh.delete(id);
          changed = true;
        }
      if (incoming.size) {
        if (atEnd) boundary.clear();
        for (const [id, post] of incoming) {
          boundary.set(id, post);
          fresh.set(id, post);
        }
        atEnd = false;
        const ordered = [...episodePosts]
          .filter(([id]) => boundary.has(id))
          .sort(([, first], [, second]) => first.createAt - second.createAt);
        publish({
          boundary: new Map(ordered),
          fresh: new Map(ordered.filter(([id]) => fresh.has(id))),
        });
      } else if (changed) publish({ boundary, fresh });
    },
    readEnd() {
      finishReading();
      dismissJump();
    },
    denyAccess() {
      finishReading();
      publish(empty);
    },
    dismissJump,
  };
}
