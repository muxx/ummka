import type { ListPage } from "./channel-list-reading.ts";

type PageTarget = { id: string; direction?: "earlier" | "later" };
export type RefreshPosition = { follow?: PageTarget; removalId?: string };
export type ListRequest = {
  kind: "first" | "refresh" | "edge";
  pages: readonly number[];
  retry?: boolean;
  restarted?: boolean;
} & RefreshPosition;

type ReadResult<Row> = {
  received: ListPage<Row>[];
  recoveredPrevious: boolean;
  end: number | null;
};

export async function readListPages<Row>(
  attempt: ListRequest,
  read: (page: number, signal: AbortSignal) => Promise<ListPage<Row>>,
  id: (row: Row) => string,
  signal: AbortSignal,
): Promise<ReadResult<Row>> {
  const received: ListPage<Row>[] = [];
  let recoveredPrevious = false;
  for (const page of attempt.pages) {
    const next = await read(page, signal);
    signal.throwIfAborted();
    received.push(next);
    if (next.next === null) break;
  }
  if (
    attempt.removalId &&
    received.at(-1)?.next === null &&
    received.every(({ rows }) => !rows.length)
  ) {
    for (let page = received[0].page - 1; page >= 0; page--) {
      const previous = await read(page, signal);
      signal.throwIfAborted();
      if (previous.rows.length || page === 0) {
        received.splice(0, received.length, { ...previous, next: null });
        recoveredPrevious = true;
        break;
      }
    }
  }
  const follow = attempt.follow;
  if (
    follow?.direction &&
    !received.some(({ rows }) => rows.some((row) => id(row) === follow.id))
  ) {
    const earlier = follow.direction === "earlier";
    let page = earlier ? 0 : received[received.length - 1].next;
    while (page !== null && (!earlier || page < received[0].page)) {
      const result = await read(page, signal);
      signal.throwIfAborted();
      if (result.rows.some((row) => id(row) === follow.id)) {
        const edge = earlier ? received[0] : received[received.length - 1];
        if (earlier && result.next === edge.page) received.unshift(result);
        else if (!earlier && result.page === edge.next) received.push(result);
        else received.splice(0, received.length, result);
        break;
      }
      page = result.next;
    }
  }
  const last = received[received.length - 1];
  const end = last.next === null ? last.page : null;

  return { received, recoveredPrevious, end };
}

export function mergeListPages<Row>(
  previous: readonly ListPage<Row>[],
  kind: ListRequest["kind"],
  { received, end }: ReadResult<Row>,
) {
  // A terminal earlier page disproves every remembered later page.
  const retained =
    kind === "edge"
      ? previous.filter(({ page }) => end === null || page < end)
      : [];
  return [...retained, ...received].sort((a, b) => a.page - b.page);
}
