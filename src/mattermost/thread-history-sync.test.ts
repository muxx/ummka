import { expect, test, vi } from "vitest";
import { ResponseError } from "../../vendor/mattermost/index.js";
import type {
  LocalPost,
  LocalThreadWindow,
  ThreadWindowQuery,
} from "./local-history.ts";
import { accountThreadHistorySync } from "./thread-history-sync.ts";
import type { ThreadPageRequest } from "./thread-page.ts";

const address = {
  teamId: "team",
  channelId: "channel",
  rootId: "root",
  collapsedThreads: true,
};
function cursor(n: number) {
  return { id: String(n), createAt: n };
}
function row(n: number) {
  return cursor(n) as LocalPost;
}

test("continues a first window of 60 until all 131 replies are stored, without scrolling", async () => {
  let oldest = 72;
  const read = async ({
    position,
  }: ThreadWindowQuery): Promise<LocalThreadWindow> => ({
    kind: "ready",
    root: row(0),
    replies: [row(position.kind === "latest" ? 131 : oldest)],
    up:
      oldest === 1
        ? { kind: "end" }
        : { kind: "remote", cursor: cursor(oldest) },
    down: { kind: "end" },
  });
  const fetch = vi.fn(async (q: ThreadPageRequest) => {
    if (q.direction === "up") {
      expect(q.cursor).toEqual(cursor(oldest));
      oldest = Math.max(1, oldest - 60);
      return {
        kind: "page" as const,
        next: oldest === 1 ? null : cursor(oldest),
      };
    }
    expect(q.cursor).toEqual(cursor(131));
    return { kind: "page" as const, next: null };
  });
  const sync = accountThreadHistorySync(
    new AbortController().signal,
    read,
    fetch,
  );
  const started = sync.ensure(address, false);
  expect(sync.ensure(address, false)).toBe(started);
  await started;
  expect(oldest).toBe(1);
  expect(fetch.mock.calls.map(([q]) => q.cursor?.createAt)).toEqual([72, 12]);
  await sync.ensure(address);
  expect(fetch.mock.calls.at(-1)?.[0].direction).toBe("down");
  expect(fetch).toHaveBeenCalledTimes(3);
});

test("ends work on lost access and rejects a repeated continuation", async () => {
  let denied = false;
  const sync = accountThreadHistorySync(
    new AbortController().signal,
    async () =>
      denied ? { kind: "unavailable", reason: "root" } : { kind: "missing" },
    async () => ({ kind: "page", next: null }),
  );
  await expect(sync.ensure(address)).rejects.toThrow("did not advance");
  denied = true;
  await expect(sync.ensure(address)).resolves.toBeUndefined();
});

test("retiring the account cancels a page before another page can start", async () => {
  const owner = new AbortController();
  let notifyStarted = () => {};
  const started = new Promise<void>((resolve) => {
    notifyStarted = resolve;
  });
  const fetchPage = vi.fn(
    async (_query: ThreadPageRequest, signal: AbortSignal) => {
      notifyStarted();
      await new Promise<void>((_, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        }),
      );
      return { kind: "page" as const, next: null };
    },
  );
  const sync = accountThreadHistorySync(
    owner.signal,
    async () => ({ kind: "missing" }),
    fetchPage,
  );
  const done = sync.ensure(address);
  await started;
  owner.abort();
  await expect(done).rejects.toMatchObject({ name: "AbortError" });
  expect(fetchPage).toHaveBeenCalledTimes(1);
});

test("unfollowing cancels background work but keeps a fill requested by a visit", async () => {
  const account = new AbortController();
  const sync = accountThreadHistorySync(
    account.signal,
    async () => ({ kind: "unavailable", reason: "root" }),
    vi.fn(),
  );
  const visited = sync.ensure(address, false);
  expect(sync.ensure(address, false, false, true)).toBe(visited);
  const background = sync.ensure({ ...address, rootId: "other" }, false);
  const cancelled = expect(background).rejects.toMatchObject({
    name: "AbortError",
  });
  sync.cancel((_address, fromVisit) => !fromVisit);
  await Promise.all([cancelled, expect(visited).resolves.toBeUndefined()]);
  account.abort();
});

test("a thread-page rate limit pauses other queued fills for Retry-After", async () => {
  vi.useFakeTimers();
  const lifetime = new AbortController();
  try {
    const limited = new ResponseError(
      new Response(null, { status: 429, headers: { "retry-after": "120" } }),
    );
    const page = vi
      .fn()
      .mockRejectedValueOnce(limited)
      .mockResolvedValue({ kind: "inaccessible" });
    const worker = accountThreadHistorySync(
      lifetime.signal,
      async () => ({ kind: "missing" }),
      page,
    );
    const first = worker.ensure(address);
    const other = worker.ensure({ ...address, rootId: "other" });
    await expect(first).rejects.toBe(limited);
    await vi.advanceTimersByTimeAsync(119999);
    expect(page).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    await other;
    expect(page).toHaveBeenCalledTimes(2);
  } finally {
    lifetime.abort();
    vi.useRealTimers();
  }
});

test.each(["stored end", "older page"] as const)(
  "a full verification joining a held %s starts at the signed head",
  async (stage) => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const read = vi.fn(async (): Promise<LocalThreadWindow> => {
      if (stage === "stored end") await held;
      return {
        kind: "ready",
        root: row(0),
        replies: [row(61)],
        up:
          stage === "stored end"
            ? { kind: "end" }
            : { kind: "remote", cursor: cursor(61) },
        down: { kind: "end" },
      };
    });
    const fetch = vi.fn(async (q: ThreadPageRequest) => {
      if (q.cursor?.id === "61") await held;
      return { kind: "page" as const, next: q.cursor ? null : cursor(120) };
    });
    const sync = accountThreadHistorySync(
      new AbortController().signal,
      read,
      fetch,
    );
    const started = sync.ensure(address, false);
    if (stage === "older page")
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    expect(sync.ensure(address, false, true)).toBe(started);
    release();
    await started;
    expect(fetch.mock.calls.map(([q]) => q.cursor?.id)).toEqual(
      stage === "stored end" ? [undefined, "120"] : ["61", undefined, "120"],
    );
  },
);
