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
      const incoming: (typeof received)[number][] = [];
      for (const row of received) {
        if (
          !created.has(row.id) ||
          wasRemoved(row.id, row) ||
          observed.has(row.id)
        )
          continue;
        observed.add(row.id);
        if (
          row.createAt >= knownTail &&
          row.userId !== userId &&
          readable(row.id, row)
        )
          incoming.push(row);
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
      dismissJump();
    },
    dismissJump,
  };
}
