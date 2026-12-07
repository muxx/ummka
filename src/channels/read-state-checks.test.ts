import { afterEach, expect, test, vi } from "vitest";
import { ResponseError } from "../../vendor/mattermost/index.js";
import { atDirectoryStep } from "../mattermost/account-directory-error.ts";
import { sidebarReadsFor } from "../mattermost/sidebar-read-queue.ts";
import {
  createAccountRosterCheck,
  createReadStateChecks,
} from "./read-state-checks.ts";

afterEach(() => vi.useRealTimers());

test("a newer receipt supersedes a queued retry and closing the scope clears outstanding retries", async () => {
  vi.useFakeTimers();
  const owner = new AbortController();
  const run = vi.fn(async (work: () => Promise<void>) => work());
  const report = vi.fn();
  const check = createReadStateChecks(owner.signal, run, report, vi.fn());
  const old = vi
    .fn()
    .mockRejectedValue(new TypeError("disconnected", { cause: "network" }));
  await check("channel/a", old, owner.signal);
  await check("team/b", old, owner.signal);
  const fresh = vi.fn().mockResolvedValue(undefined);
  await check("channel/a", fresh, owner.signal);
  await vi.advanceTimersByTimeAsync(1000);
  expect(run).toHaveBeenCalledOnce();
  expect(old).toHaveBeenCalledTimes(3);
  expect(fresh).toHaveBeenCalledOnce();
  owner.abort();
  await vi.advanceTimersByTimeAsync(30_000);
  expect(run).toHaveBeenCalledOnce();
  expect(report).not.toHaveBeenCalled();
});

test("a retry reports an expired session once and stops retrying", async () => {
  vi.useFakeTimers();
  const owner = new AbortController();
  const report = vi.fn();
  const check = createReadStateChecks(
    owner.signal,
    (task) => task(),
    report,
    vi.fn(),
  );
  const expired = new ResponseError(new Response(null, { status: 401 }));
  const read = vi
    .fn()
    .mockRejectedValueOnce(
      new ResponseError(new Response(null, { status: 503 })),
    )
    .mockRejectedValueOnce(expired);
  await check("team/b", read, owner.signal);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(read).toHaveBeenCalledTimes(2);
  expect(report).toHaveBeenCalledExactlyOnceWith(expired);
  owner.abort();
});

test("a rate-limited read waits for the server's retry time", async () => {
  vi.useFakeTimers();
  const owner = new AbortController();
  const check = createReadStateChecks(
    owner.signal,
    (task) => task(),
    vi.fn(),
    vi.fn(),
  );
  const read = vi
    .fn()
    .mockRejectedValueOnce(
      new ResponseError(
        new Response(null, { status: 429, headers: { "Retry-After": "5" } }),
      ),
    )
    .mockResolvedValue(undefined);
  await check("channel/a", read, owner.signal);
  await vi.advanceTimersByTimeAsync(4999);
  expect(read).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1);
  expect(read).toHaveBeenCalledTimes(2);
  owner.abort();
});

test("a replacement reconnect acquires the same team queue while the retired retry is in flight", async () => {
  vi.useFakeTimers();
  const owner = new AbortController();
  const report = vi.fn();
  const check = createReadStateChecks(
    owner.signal,
    (work) => work(),
    report,
    vi.fn(),
  );
  const queue = sidebarReadsFor(owner.signal, "team");
  let release!: () => void;
  const held = new Promise<void>((done) => {
    release = done;
  });
  let retrySignal: AbortSignal | undefined;
  const old = vi
    .fn<(signal: AbortSignal) => Promise<void>>()
    .mockRejectedValueOnce(
      new ResponseError(new Response(null, { status: 503 })),
    )
    .mockImplementationOnce(async (active) => {
      retrySignal = active;
      await held;
    });
  await check("team/a", (signal) => queue.passive(signal, old), owner.signal);
  await vi.advanceTimersByTimeAsync(1000);
  expect(retrySignal?.aborted).toBe(false);
  const fresh = vi.fn().mockResolvedValue(undefined);
  const reconnect = check(
    "team/a",
    (signal) => queue.passive(signal, fresh),
    owner.signal,
  );
  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(fresh).toHaveBeenCalledOnce();
    expect(retrySignal?.aborted).toBe(true);
    await reconnect;
    expect(report).not.toHaveBeenCalled();
  } finally {
    release();
    owner.abort();
    await reconnect.catch(() => {});
  }
});

test("a superseded roster and a transient signed directory step retry without another socket notice", async () => {
  vi.useFakeTimers();
  const owner = new AbortController();
  const report = vi.fn();
  const check = createReadStateChecks(
    owner.signal,
    (task) => task(),
    report,
    vi.fn(),
  );
  const read = vi
    .fn()
    .mockResolvedValueOnce(false)
    .mockImplementationOnce(() =>
      atDirectoryStep("teams", async () => {
        throw new ResponseError(new Response(null, { status: 503 }));
      }),
    )
    .mockResolvedValueOnce(true);
  await check("teamDirectory", read, owner.signal);
  await vi.advanceTimersByTimeAsync(3000);
  expect(read).toHaveBeenCalledTimes(3);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(read).toHaveBeenCalledTimes(3);
  expect(report).not.toHaveBeenCalled();
  owner.abort();
});

test.each(["switch team", "close account"])(
  "a held roster check follows its account on %s",
  async (action) => {
    const account = new AbortController();
    const workspace = new AbortController();
    const expired = new ResponseError(new Response(null, { status: 401 }));
    let release!: () => void;
    const held = new Promise<void>((done) => {
      release = done;
    });
    const roster = vi.fn(async (_signal: AbortSignal) => {
      await held;
      throw expired;
    });
    const report = vi.fn();
    const check = createReadStateChecks(
      workspace.signal,
      (task) => task(),
      vi.fn(),
      createAccountRosterCheck(account.signal, roster, report),
    );
    await check(
      "team/open",
      async () => {
        throw new ResponseError(new Response(null, { status: 403 }));
      },
      workspace.signal,
      () => workspace.abort(),
    );
    expect(roster).toHaveBeenCalledOnce();
    expect(roster.mock.calls[0][0].aborted).toBe(false);
    if (action === "close account") account.abort();
    expect(roster.mock.calls[0][0].aborted).toBe(action === "close account");
    release();
    if (action === "switch team")
      await vi.waitFor(() =>
        expect(report).toHaveBeenCalledExactlyOnceWith(expired),
      );
    else {
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(report).not.toHaveBeenCalled();
    }
    account.abort();
  },
);

test("a reconnect waits through catalog retries and retirement cancels the queued attempt", async () => {
  vi.useFakeTimers();
  const owner = new AbortController();
  const check = createReadStateChecks(owner.signal, (task) => task(), vi.fn());
  const delivery = new AbortController();
  const read = vi
    .fn()
    .mockResolvedValueOnce(false)
    .mockResolvedValueOnce(false)
    .mockResolvedValueOnce(true);
  const settled = vi.fn();
  const first = check(
    "team/a",
    read,
    delivery.signal,
    undefined,
    "throughRetries",
  ).then(settled);
  await vi.advanceTimersByTimeAsync(500);
  expect(settled).not.toHaveBeenCalled();
  delivery.abort();
  await first;
  await vi.advanceTimersByTimeAsync(1000);
  expect(read).toHaveBeenCalledTimes(1);
  const replacement = check(
    "team/a",
    read,
    owner.signal,
    undefined,
    "throughRetries",
  );
  await vi.advanceTimersByTimeAsync(1000);
  await replacement;
  expect(read).toHaveBeenCalledTimes(3);
  owner.abort();
});

test("post bursts publish a slow channel count and coalesce the remaining reads behind its writes", async () => {
  vi.useFakeTimers();
  const owner = new AbortController();
  const barrier = vi.fn(
    async (work: () => Promise<void>, _ids?: readonly string[]) => work(),
  );
  const check = createReadStateChecks(owner.signal, barrier, vi.fn());
  const published: number[] = [];
  const schedule = (version: number) =>
    check(
      "channel/a",
      async (signal) => {
        await new Promise((resolve) => setTimeout(resolve, 100));
        signal.throwIfAborted();
        published.push(version);
      },
      owner.signal,
      undefined,
      "postActivity",
    );
  await schedule(1);
  await vi.advanceTimersByTimeAsync(40);
  await schedule(2);
  await vi.advanceTimersByTimeAsync(40);
  await schedule(3);
  await vi.advanceTimersByTimeAsync(30);
  expect(published).toEqual([1]);
  await vi.advanceTimersByTimeAsync(100);
  expect(published).toEqual([1, 3]);
  expect(barrier.mock.calls.map((call) => call[1])).toEqual([["a"], ["a"]]);
  owner.abort();
});

test("later posts retain Retry-After and a personal mark can supersede the delayed count", async () => {
  vi.useFakeTimers();
  const owner = new AbortController();
  const check = createReadStateChecks(owner.signal, (task) => task(), vi.fn());
  const rateLimited = vi
    .fn()
    .mockRejectedValue(
      new ResponseError(
        new Response(null, { status: 429, headers: { "Retry-After": "5" } }),
      ),
    );
  const post = vi.fn().mockResolvedValue(true);
  const mark = vi.fn().mockResolvedValue(true);
  await check(
    "channel/a",
    rateLimited,
    owner.signal,
    undefined,
    "postActivity",
  );
  await vi.advanceTimersByTimeAsync(1);
  await check("channel/a", post, owner.signal, undefined, "postActivity");
  await vi.advanceTimersByTimeAsync(4990);
  expect(post).not.toHaveBeenCalled();
  await check("channel/a", mark, owner.signal, undefined, "afterChannelWrites");
  await vi.advanceTimersByTimeAsync(10000);
  expect(mark).toHaveBeenCalledOnce();
  expect(post).not.toHaveBeenCalled();
  owner.abort();
});
