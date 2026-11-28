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

export function createLiveUnread() {
  let state = empty;
  let atEnd = true;
  let endVisits = 0;
  let knownTail = 0;
  const observed = new Set<string>();
  const waitingForAddress = new Map<string, PostStamp>();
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
    afterReading(away: boolean) {
      const visit = endVisits;
      return () => away && visit === endVisits;
    },
    restrict(access: LiveHistoryAccess) {
      if (access.kind === "cutoff") cutoff = Math.max(cutoff, access.time);
      else unavailable.add(access.postId);
      for (const [id, post] of waitingForAddress)
        if (!readable(id, post)) waitingForAddress.delete(id);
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
      addresses: readonly ChannelPostChange[],
      received: readonly Pick<
        LocalPost,
        "id" | "userId" | "createAt" | "rootId"
      >[],
      before: readonly Pick<LocalPost, "id" | "createAt">[],
      userId: string,
      readingAway: boolean,
      latest: boolean,
    ) {
      const removed = new Set(
        addresses
          .filter((row) => row.kind === "deleted")
          .map((row) => row.postId),
      );
      const wasRemoved = (id: string, { rootId }: PostStamp) =>
        removed.has(id) || (rootId !== null && removed.has(rootId));
      const created = new Set(
        addresses
          .filter((row) => row.kind === "created")
          .map((row) => row.postId),
      );
      for (const row of before) {
        observed.add(row.id);
        if (latest) knownTail = Math.max(knownTail, row.createAt);
      }
      if (removed.size)
        for (const [id, post] of waitingForAddress)
          if (wasRemoved(id, post)) waitingForAddress.delete(id);
      type Received = (typeof received)[number];
      const eligible = (row: Received) =>
        readingAway &&
        !wasRemoved(row.id, row) &&
        readable(row.id, row) &&
        (waitingForAddress.has(row.id) ||
          (!observed.has(row.id) && row.createAt >= knownTail));
      const firstAddress = received.findIndex(
        (row) => created.has(row.id) && eligible(row),
      );
      const incoming: Received[] = [];
      for (const [index, row] of received.entries()) {
        const foreign = row.userId !== userId && eligible(row);
        if (created.has(row.id)) {
          waitingForAddress.delete(row.id);
          observed.add(row.id);
          if (foreign) incoming.push(row);
        } else if (foreign && firstAddress >= 0 && index > firstAddress) {
          // A latest page can commit later posts before their signed notices.
          // Only the tail after a confirmed new address can supply them.
          const { rootId, createAt } = row;
          waitingForAddress.set(row.id, { rootId, createAt });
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
      if (incoming.length && readingAway) {
        if (atEnd) boundary.clear();
        for (const { id, createAt, rootId } of incoming) {
          const post = { createAt, rootId };
          boundary.set(id, post);
          fresh.set(id, post);
        }
        atEnd = false;
        changed = true;
      }
      if (changed) {
        const position = new Map(received.map(({ id }, index) => [id, index]));
        const ordered = (posts: ReadonlyMap<string, PostStamp>) =>
          new Map(
            [...posts].sort(
              ([a, first], [b, second]) =>
                first.createAt - second.createAt ||
                (position.get(a) ?? -1) - (position.get(b) ?? -1),
            ),
          );
        publish({ boundary: ordered(boundary), fresh: ordered(fresh) });
      }
    },
    readEnd() {
      atEnd = true;
      endVisits++;
      waitingForAddress.clear();
      dismissJump();
    },
    dismissJump,
  };
}
