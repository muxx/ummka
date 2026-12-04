import { afterEach, expect, test, vi } from "vitest";
import { ResponseError } from "../../vendor/mattermost/index.js";
import { atDirectoryStep } from "../mattermost/account-directory-error.ts";
import { sidebarReadsFor } from "../mattermost/sidebar-read-queue.ts";
import { createReadStateChecks } from "./read-state-checks.ts";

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

test("a confirmed team denial keeps account session handling after the open channel retires", async () => {
  const owner = new AbortController();
  const channel = new AbortController();
  const expired = new ResponseError(new Response(null, { status: 401 }));
  const roster = vi.fn(async (signal: AbortSignal) => {
    await Promise.resolve();
    expect(signal.aborted).toBe(false);
    throw expired;
  });
  const report = vi.fn();
  const check = createReadStateChecks(
    owner.signal,
    (task) => task(),
    report,
    roster,
  );
  await check(
    "team/open",
    async () => {
      throw new ResponseError(new Response(null, { status: 403 }));
    },
    channel.signal,
    () => channel.abort(),
  );
  expect(roster).toHaveBeenCalledOnce();
  expect(report).toHaveBeenCalledExactlyOnceWith(expired);
  owner.abort();
});
