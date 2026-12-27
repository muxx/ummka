import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { ListPage, PageReading } from "./channel-list-reading.ts";
import { useChannelListPages } from "./use-channel-list-pages.ts";

afterEach(cleanup);

function start(pages: number[]) {
  const channelId = "channel";
  const load = vi.fn(
    async (page: number): Promise<ListPage<string>> => ({
      page,
      rows: [`row-${page}`],
      next: page + 1,
    }),
  );
  const history = new Map<string, PageReading<string>>([
    [
      channelId,
      {
        query: "",
        pages: pages.map((page) => ({
          page,
          rows: [`cached-${page}`],
          next: page + 1,
        })),
        place: {
          ids: pages.map((page) => `cached-${page}`),
          offset: 0,
          index: 0,
          visible: 1,
        },
      },
    ],
  ]);
  const { result } = renderHook(() =>
    useChannelListPages({
      history,
      channelId,
      online: true,
      load,
      id: String,
      sessionIssue: vi.fn(),
    }),
  );
  const ready = () =>
    waitFor(() => expect(result.current.state.status).toBe("ready"));
  return { result, load, ready, history, channelId };
}

test("drops contradicted deep rows as soon as a terminal empty prepend arrives and retries only the first page", async () => {
  const { result, load, ready } = start([4, 5, 6]);
  await ready();
  let failHead!: (cause: Error) => void;
  load.mockResolvedValueOnce({ page: 3, rows: [], next: null });
  load.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        failHead = reject;
      }),
  );
  act(() => result.current.more(3));
  await waitFor(() =>
    expect(load.mock.calls.map(([page]) => page)).toEqual([4, 5, 6, 3, 0]),
  );
  expect(result.current.rows).toEqual([]);
  expect(result.current.state.status).toBe("loading");
  await act(async () => failHead(new Error("offline")));
  expect(result.current.state.status).toBe("failed");
  expect(result.current.rows).toEqual([]);
  load.mockResolvedValueOnce({ page: 0, rows: ["fresh"], next: 1 });
  act(() => result.current.retry());
  await ready();
  expect(result.current.rows).toEqual(["fresh"]);
  expect(result.current.before).toBeNull();
  expect(result.current.next).toBe(1);
  expect(load.mock.calls.map(([page]) => page)).toEqual([4, 5, 6, 3, 0, 0]);
});

test("uses a nonempty terminal prepend as the last page and keeps its earlier neighbor available", async () => {
  const { result, load, ready } = start([4, 5, 6]);
  await ready();
  load.mockResolvedValueOnce({ page: 3, rows: ["new ending"], next: null });
  act(() => result.current.more(3));
  await ready();
  expect(result.current.rows).toEqual(["new ending"]);
  expect(result.current.before).toBe(2);
  expect(result.current.next).toBeNull();
  expect(load.mock.calls.map(([page]) => page)).toEqual([4, 5, 6, 3]);
  act(() => result.current.more(2));
  await ready();
  expect(result.current.rows).toEqual(["row-2", "new ending"]);
  expect(result.current.before).toBe(1);
  expect(result.current.next).toBeNull();
});

test("keeps the preceding exact-full pages when a following empty page confirms the end", async () => {
  const { result, load, ready } = start([0, 1, 2]);
  await ready();
  load.mockResolvedValueOnce({ page: 3, rows: [], next: null });
  act(() => result.current.more(3));
  await ready();
  expect(result.current.rows).toEqual(["row-0", "row-1", "row-2"]);
  expect(result.current.next).toBeNull();
  expect(load.mock.calls.map(([page]) => page)).toEqual([0, 1, 2, 3]);
});

test("starts at the administrator prefix when a promoted member leaves a deep roster window", async () => {
  const { result, load, ready } = start([8, 9]);
  await ready();
  load
    .mockResolvedValueOnce({ page: 8, rows: ["fresh-8"], next: 9 })
    .mockResolvedValueOnce({ page: 9, rows: ["fresh-9"], next: 10 })
    .mockResolvedValueOnce({ page: 0, rows: ["row-9"], next: 1 });
  act(() =>
    result.current.refresh({ follow: { id: "row-9", direction: "earlier" } }),
  );
  await ready();
  expect(result.current.rows).toEqual(["row-9"]);
  expect(result.current.before).toBeNull();
  expect(result.current.next).toBe(1);
  expect(load.mock.calls.map(([page]) => page)).toEqual([8, 9, 8, 9, 0]);
});

test("walks back past empty pages after removal and treats the first surviving page as terminal", async () => {
  const { result, load, ready } = start([3, 4]);
  await ready();
  load
    .mockClear()
    .mockResolvedValueOnce({ page: 3, rows: [], next: null })
    .mockResolvedValueOnce({ page: 2, rows: [], next: 3 })
    .mockResolvedValueOnce({ page: 1, rows: ["survivor"], next: 2 });
  act(() => result.current.refresh({ removalId: "row-3" }));
  await ready();
  expect(load.mock.calls.map(([page]) => page)).toEqual([3, 2, 1]);
  expect(result.current.rows).toEqual(["survivor"]);
  expect(result.current.before).toBe(0);
  expect(result.current.next).toBeNull();
  expect(result.current.state.recoveredPrevious).toBe(true);
});

test.each([2, 4])(
  "follows a demoted member to page %i without joining disjoint windows",
  async (destination) => {
    const { result, load, ready } = start([0, 1]);
    await ready();
    load.mockClear().mockImplementation(async (page) => ({
      page,
      rows: [page === destination ? "row-0" : `new-${page}`],
      next: page === destination ? null : page + 1,
    }));
    act(() =>
      result.current.refresh({ follow: { id: "row-0", direction: "later" } }),
    );
    await ready();
    expect(load.mock.calls.map(([page]) => page)).toEqual(
      destination === 2 ? [0, 1, 2] : [0, 1, 2, 3, 4],
    );
    expect(result.current.rows).toEqual(
      destination === 2 ? ["new-0", "new-1", "row-0"] : ["row-0"],
    );
    expect(result.current.next).toBeNull();
  },
);

test("an obsolete member lookup cannot continue paging or discard the new window", async () => {
  const { result, load, ready } = start([1]);
  await ready();
  let resolve!: (value: ListPage<string>) => void;
  load
    .mockClear()
    .mockResolvedValueOnce({ page: 1, rows: ["elsewhere"], next: 2 })
    .mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
  act(() =>
    result.current.refresh({ follow: { id: "row-1", direction: "later" } }),
  );
  await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
  act(() => result.current.refresh());
  await ready();
  await act(async () => resolve({ page: 2, rows: ["old"], next: 3 }));
  expect(load.mock.calls.map(([page]) => page)).toEqual([1, 2, 1]);
  expect(result.current.rows).toEqual(["row-1"]);
  expect(result.current.next).toBe(2);
});

test("a replacement between the terminal page and its commit preserves the saved reading window", async () => {
  const { result, load, ready, history, channelId } = start([1]);
  await ready();
  const saved = history.get(channelId);
  expect(saved).toBeDefined();
  let resolve!: (value: ListPage<string>) => void;
  load
    .mockClear()
    .mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    )
    .mockResolvedValueOnce({ page: 1, rows: ["replacement"], next: 2 });
  act(() => result.current.refresh());
  resolve({ page: 1, rows: ["obsolete"], next: null });
  // Let readListPages return the terminal page, then supersede its request
  // before the hook resumes to invalidate history.
  await Promise.resolve();
  act(() => result.current.refresh());
  await ready();
  expect(load.mock.calls.map(([page]) => page)).toEqual([1, 1]);
  expect(result.current.rows).toEqual(["replacement"]);
  expect(history.get(channelId)).toBe(saved);
});
