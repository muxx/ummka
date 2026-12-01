import type { ChannelPostChange } from "../mattermost/account-channel-events.ts";
import type {
  LiveHistoryAccess,
  LocalPost,
} from "../mattermost/local-history.ts";

type PostStamp = Pick<LocalPost, "createAt" | "rootId">;
type TimedId = Pick<LocalPost, "id" | "createAt">;
type Snapshot = {
  boundary: ReadonlyMap<string, PostStamp>;
  fresh: ReadonlyMap<string, PostStamp>;
};
const empty: Snapshot = { boundary: new Map(), fresh: new Map() };

export type LiveUnread = ReturnType<typeof createLiveUnread>;
type ReadingPosition = "away" | "following" | "inactive";
type SignedPage = { kind: "signed-page"; removed?: readonly string[] };

/** Update tie order only for IDs whose relative order this page confirms. */
export function adoptPostOrder<T extends { createAt: number }>(
  posts: Map<string, T>,
  page: readonly TimedId[],
) {
  if (posts.size < 2 || page.length < 2) return;
  const groups = new Map<number, Map<string, T>>();
  for (const { id, createAt } of page) {
    const post = posts.get(id);
    if (!post || post.createAt !== createAt) continue;
    const group = groups.get(createAt) ?? new Map<string, T>();
    group.set(id, post);
    groups.set(createAt, group);
  }
  const replacements = new Map(
    [...groups].flatMap(([time, entries]) =>
      entries.size > 1 ? [[time, entries.entries()] as const] : [],
    ),
  );
  if (!replacements.size) return;
  const ordered = Array.from(posts, ([id, post]): [string, T] => {
    const group = groups.get(post.createAt);
    if (group?.has(id)) {
      const next = replacements.get(post.createAt)?.next().value;
      if (next) return next;
    }
    return [id, post];
  });
  posts.clear();
  for (const [id, post] of ordered) posts.set(id, post);
}

export function createLiveUnread() {
  let state = empty;
  let atEnd = true;
  // Older timestamps cannot replay a settled row. Keep identity for ties.
  let knownTail = 0;
  const observed = new Map<string, number>();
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
  function remember(id: string, time: number) {
    if (time >= knownTail) observed.set(id, time);
  }
  function rememberLatest(rows: readonly TimedId[]) {
    const time = rows.reduce(
      (max, row) => Math.max(max, row.createAt),
      knownTail,
    );
    if (time > knownTail) {
      knownTail = time;
      for (const [id, at] of observed) if (at < knownTail) observed.delete(id);
    }
    for (const { id, createAt } of rows) remember(id, createAt);
  }
  function finishReading() {
    atEnd = true;
    if (!episodePosts.size) return;
    rememberLatest(
      Array.from(episodePosts, ([id, { createAt }]) => ({ id, createAt })),
    );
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
    rememberLatest,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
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
      source: readonly ChannelPostChange[] | SignedPage,
      received: readonly Pick<
        LocalPost,
        "id" | "userId" | "createAt" | "rootId"
      >[],
      before: readonly TimedId[],
      userId: string,
      position: ReadingPosition,
      latest: boolean,
    ) {
      const readingAway = position === "away";
      const signed = "kind" in source;
      const addresses = signed ? [] : source;
      const removed = new Set(signed ? source.removed : undefined);
      for (const row of addresses)
        if (row.kind === "deleted") removed.add(row.postId);
      for (const id of removed)
        remember(
          id,
          episodePosts.get(id)?.createAt ?? observed.get(id) ?? knownTail,
        );
      const wasRemoved = (id: string, { rootId }: PostStamp) =>
        removed.has(id) || (rootId !== null && removed.has(rootId));
      const created = new Map(
        addresses
          .filter((row) => row.kind === "created")
          .map((row) => [row.postId, row.rootId]),
      );
      if (latest) rememberLatest(before);
      else for (const { id, createAt } of before) remember(id, createAt);
      if (signed && latest && position === "following") {
        rememberLatest(received);
        finishReading();
        dismissJump();
      }
      if (removed.size)
        for (const [id, post] of episodePosts) {
          if (!wasRemoved(id, post)) continue;
          episodePosts.delete(id);
          remember(id, post.createAt);
        }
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
      const hasLatestTail = latest && (signed || created.size > 0);
      const incoming = new Map<string, PostStamp>();
      const pageIds = new Set(received.map(({ id }) => id));
      for (const [id, stamp] of episodePosts) {
        if (!awaitingAddress(id) || !created.has(id) || pageIds.has(id))
          continue;
        remember(id, stamp.createAt);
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
          remember(id, createAt);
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
      adoptPostOrder(episodePosts, received);
      // A signed tail has now either reserved, followed, or skipped each row.
      // Older IDs no longer need membership once their timestamps precede it.
      if (signed && latest && readingAway) rememberLatest(received);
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
        changed = true;
      }
      if (atEnd || boundary.size < 2) {
        if (changed) publish({ boundary, fresh });
        return;
      }
      const ordered = [...episodePosts]
        .filter(([id]) => boundary.has(id))
        .sort(([, first], [, second]) => first.createAt - second.createAt);
      const previous = state.boundary.keys();
      if (changed || ordered.some(([id]) => previous.next().value !== id))
        publish({
          boundary: new Map(ordered),
          fresh: new Map(ordered.filter(([id]) => fresh.has(id))),
        });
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
