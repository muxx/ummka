import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Configuration } from "../../vendor/mattermost/index.js";
import { accountPresence } from "./account-presence.ts";

const id = (n: number) => n.toString().padStart(26, "a");
const row = (userId: string, status = "dnd") => ({
  user_id: userId,
  status,
  manual: true,
  last_activity_at: 1700000000123,
  dnd_end_time: 1700003580,
});
type Visit = {
  ids: string[];
  signal: AbortSignal;
  fail: (error: unknown) => void;
  respond: (response: Response) => void;
  reply: (rows: unknown, status?: number) => void;
};
function fixture() {
  const visits: Visit[] = [];
  const presence = accountPresence(
    new Configuration({
      basePath: "https://chat.example.test",
      accessToken: "fixture",
      fetchApi: async (url, options) => {
        expect(String(url)).toBe(
          "https://chat.example.test/api/v4/users/status/ids",
        );
        expect(options?.method).toBe("POST");
        expect(new Headers(options?.headers).get("Authorization")).toBe(
          "Bearer fixture",
        );
        return new Promise((resolve, reject) =>
          visits.push({
            ids: JSON.parse(String(options?.body)),
            signal: options?.signal as AbortSignal,
            fail: reject,
            respond: resolve,
            reply: (rows, status = 200) =>
              resolve(Response.json(rows, { status })),
          }),
        );
      },
    }),
    id(1),
  );
  return { presence, visits };
}
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());
const flush = () => vi.advanceTimersByTimeAsync(0);

test("visible watchers share sequential batches of 200 and one minute clock", async () => {
  const { presence, visits } = fixture();
  const ids = Array.from({ length: 201 }, (_, i) => id(i));
  const first = vi.fn(),
    second = vi.fn();
  const stop = presence.watch(ids.slice(0, 150), first);
  const stop2 = presence.watch(ids.slice(75), second);
  presence.setActive(true);
  await flush();
  expect(visits.map((v) => v.ids)).toEqual([ids.slice(0, 200)]);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(visits).toHaveLength(1);
  visits[0].reply([...visits[0].ids].reverse().map((k) => row(k)));
  await flush();
  expect(visits.map((v) => v.ids)).toEqual([ids.slice(0, 200), [ids[200]]]);
  visits[1].reply([row(ids[200])]);
  await flush();
  expect(first).toHaveBeenCalledTimes(1);
  expect(second).toHaveBeenCalledTimes(2);
  expect(presence.get(ids[0])).toMatchObject({
    status: "dnd",
    dndEndTime: 1700003580,
    lastActivityAt: 1700000000123,
  });
  await vi.advanceTimersByTimeAsync(59_999);
  expect(visits).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(visits[2].ids).toEqual(ids.slice(0, 200));
  stop();
  stop2();
  expect(visits[2].signal.aborted).toBe(true);
  await vi.advanceTimersByTimeAsync(120_000);
  expect(visits).toHaveLength(3);
});

test("resume reads immediately, a stale response cannot restore cleared or replaced scopes", async () => {
  const { presence, visits } = fixture();
  const stop = presence.watch([id(1)], vi.fn());
  presence.setActive(true);
  await flush();
  visits[0].reply([row(id(1))]);
  await flush();
  await vi.advanceTimersByTimeAsync(60_000);
  presence.setActive(false);
  expect(visits[1].signal.aborted).toBe(true);
  expect(presence.get(id(1))?.status).toBe("dnd");
  await vi.advanceTimersByTimeAsync(180_000);
  expect(visits).toHaveLength(2);
  presence.setActive(true);
  await flush();
  expect(visits).toHaveLength(2);
  visits[1].reply([row(id(1), "online")]);
  await flush();
  expect(presence.get(id(1))?.status).toBe("dnd");
  expect(visits[2].ids).toEqual([id(1)]);
  visits[2].reply([]);
  await flush();
  expect(presence.get(id(1))).toBeUndefined();
  await vi.advanceTimersByTimeAsync(60_000);
  stop();
  presence.watch([id(2)], vi.fn());
  await flush();
  expect(visits[3].signal.aborted).toBe(true);
  expect(visits).toHaveLength(4);
  visits[3].reply([row(id(1))]);
  await flush();
  expect(presence.get(id(1))).toBeUndefined();
  expect(visits[4].ids).toEqual([id(2)]);
  presence.close();
  expect(visits[4].signal.aborted).toBe(true);
  visits[4].reply([row(id(2))]);
  await flush();
  expect(presence.get(id(2))).toBeUndefined();
  const replacement = fixture();
  expect(replacement.presence.get(id(2))).toBeUndefined();
});

test("a temporary error keeps another queued batch eligible", async () => {
  const { presence, visits } = fixture();
  const first = vi.fn(),
    next = vi.fn();
  presence.watch([id(1)], first);
  presence.setActive(true);
  await flush();
  presence.watch([id(2)], next);
  visits[0].fail(new TypeError("Network failed", { cause: "network" }));
  await flush();
  expect(first).toHaveBeenCalledWith("network");
  expect(visits[1].ids).toEqual([id(2)]);
  visits[1].reply([row(id(2))]);
  await flush();
  expect(presence.get(id(2))?.status).toBe("dnd");
  expect(next).toHaveBeenCalledWith(undefined);
  presence.close();
});

test("a new batch waits for the prior HTTP error body to close", async () => {
  const { presence, visits } = fixture();
  const changed = vi.fn();
  let finishCancellation!: () => void;
  const cancellation = new Promise<void>((resolve) => {
    finishCancellation = resolve;
  });
  const cancel = vi.fn(() => cancellation);
  presence.watch([id(1)], changed);
  presence.setActive(true);
  await flush();
  presence.watch([id(2)], vi.fn());
  visits[0].respond(
    new Response(new ReadableStream({ cancel }), { status: 500 }),
  );
  await flush();
  expect(cancel).toHaveBeenCalledOnce();
  expect(visits).toHaveLength(1);
  finishCancellation();
  await flush();
  expect(changed).toHaveBeenCalledWith("failed");
  expect(visits[1].ids).toEqual([id(2)]);
  visits[1].reply([]);
  await flush();
  presence.close();
});

test("last known values survive a temporary failure, an expired session clears only its account", async () => {
  const { presence, visits } = fixture();
  const other = fixture();
  const changed = vi.fn();
  other.presence.watch([id(1)], vi.fn());
  other.presence.setActive(true);
  presence.watch([id(1)], changed);
  presence.setActive(true);
  await flush();
  other.visits[0].reply([row(id(1), "online")]);
  visits[0].reply([row(id(1), "offline")]);
  await flush();
  await vi.advanceTimersByTimeAsync(60_000);
  visits[1].fail(new TypeError("Network failed", { cause: "network" }));
  await flush();
  expect(presence.get(id(1))?.status).toBe("offline");
  expect(changed).toHaveBeenLastCalledWith("network");
  await vi.advanceTimersByTimeAsync(60_000);
  visits[2].reply({ message: "signed out" }, 401);
  await flush();
  expect(changed).toHaveBeenLastCalledWith("unauthorized");
  expect(presence.get(id(1))).toBeUndefined();
  expect(other.presence.get(id(1))?.status).toBe("online");
  await vi.advanceTimersByTimeAsync(120_000);
  expect(visits).toHaveLength(3);
  other.presence.close();
});

test("a malformed response never inserts a different person or partially replaces their cached batch", async () => {
  const { presence, visits } = fixture();
  const changed = vi.fn();
  presence.watch([id(1), id(2)], changed);
  presence.setActive(true);
  await flush();
  visits[0].reply([row(id(1)), row(id(2))]);
  await flush();
  await vi.advanceTimersByTimeAsync(60_000);
  visits[1].reply([row(id(1), "online"), row(id(3))]);
  await flush();
  expect(presence.get(id(1))?.status).toBe("dnd");
  expect(presence.get(id(3))).toBeUndefined();
  expect(changed).toHaveBeenLastCalledWith("failed");
  expect(() => presence.watch(["bad"], vi.fn())).toThrow(TypeError);
  presence.close();
});
function editablePresence() {
  const ownerId = id(1);
  const peerId = id(2);
  const visits: {
    path: string;
    method: string;
    body: unknown;
    signal: AbortSignal;
    finish(body: unknown, status?: number): void;
  }[] = [];
  const presence = accountPresence(
    new Configuration({
      basePath: "https://server.example.test/mm",
      accessToken: "synthetic",
      fetchApi: async (url, init) =>
        new Promise((resolve) => {
          expect(new Headers(init?.headers).get("Authorization")).toBe(
            "Bearer synthetic",
          );
          visits.push({
            path: new URL(String(url)).pathname,
            method: String(init?.method),
            body: JSON.parse(String(init?.body)),
            signal: init?.signal as AbortSignal,
            finish: (body, status = 200) =>
              resolve(Response.json(body, { status })),
          });
        }),
    }),
    ownerId,
  );
  return { presence, ownerId, peerId, visits };
}

test.each(["row", "missing", "network"])(
  "a late batch (%s) cannot overwrite a confirmed own update; peers still receive their result",
  async (stale) => {
    const { ownerId, peerId, visits, presence } = editablePresence();
    const own = vi.fn(),
      peer = vi.fn();
    presence.watch([ownerId], own);
    presence.watch([peerId], peer);
    presence.setActive(true);
    await flush();
    expect(visits.map((r) => r.body)).toEqual([[ownerId, peerId]]);
    const pending = presence.setOwn({ status: "dnd", dndEndTime: 1700003609 });
    await flush();
    expect(visits[1]).toMatchObject({
      method: "PUT",
      path: `/mm/api/v4/users/${ownerId}/status`,
      body: { user_id: ownerId, status: "dnd", dnd_end_time: 1700003609 },
    });
    expect(presence.get(ownerId)).toBeUndefined();
    await expect(presence.setOwn({ status: "away" })).rejects.toThrow(
      "in progress",
    );
    visits[1].finish(row(ownerId, "dnd"));
    expect((await pending).dndEndTime).toBe(1700003580);
    expect(own).toHaveBeenCalledTimes(1);
    expect(peer).not.toHaveBeenCalled();
    visits[0].finish(
      stale === "row"
        ? [row(ownerId, "away"), row(peerId, "online")]
        : stale === "missing"
          ? [row(peerId, "online")]
          : {},
      stale === "network" ? 503 : 200,
    );
    await flush();
    expect(presence.get(ownerId)?.status).toBe("dnd");
    expect(own).toHaveBeenCalledTimes(1);
    expect(peer).toHaveBeenCalledTimes(1);
    if (stale === "network") expect(peer).toHaveBeenCalledWith("failed");
    else expect(presence.get(peerId)?.status).toBe("online");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(visits).toHaveLength(3);
    visits[2].finish([row(ownerId, "away"), row(peerId, "online")]);
    await flush();
    expect(presence.get(ownerId)?.status).toBe("away");
    presence.close();
  },
);

test("the read may complete before the PUT; a different owner, mismatched status or malformed acknowledgement cannot replace it", async () => {
  const { ownerId, peerId, visits, presence } = editablePresence();
  const changed = vi.fn();
  presence.watch([ownerId], changed);
  presence.setActive(true);
  await flush();
  const change = presence.setOwn({ status: "offline" });
  await flush();
  visits[0].finish([row(ownerId, "away")]);
  await flush();
  expect(presence.get(ownerId)?.status).toBe("away");
  visits[1].finish(row(ownerId, "offline"));
  expect((await change).status).toBe("offline");
  for (const wire of [
    row(peerId, "away"),
    row(ownerId, "dnd"),
    { ...row(ownerId, "away"), manual: "bad" },
  ]) {
    const rejected = presence.setOwn({ status: "away" });
    await flush();
    visits.at(-1)?.finish(wire);
    await expect(rejected).rejects.toThrow();
  }
  const denied = presence.setOwn({ status: "away" });
  await flush();
  visits.at(-1)?.finish({ message: "unavailable" }, 403);
  await expect(denied).rejects.toMatchObject({ response: { status: 403 } });
  expect(changed).toHaveBeenCalledTimes(2);
  expect(presence.get(ownerId)?.status).toBe("offline");
  const retry = presence.setOwn({ status: "online" });
  await flush();
  visits.at(-1)?.finish({ ...row(ownerId, "online"), manual: false });
  expect((await retry).manual).toBe(false);
  const lost = presence.setOwn({ status: "away" });
  await flush();
  visits.at(-1)?.finish({ message: "expired" }, 401);
  await expect(lost).rejects.toMatchObject({ response: { status: 401 } });
  expect(changed).toHaveBeenLastCalledWith("unauthorized");
  expect(presence.get(ownerId)).toBeUndefined();
  await expect(presence.setOwn({ status: "online" })).rejects.toBe(
    "unknown_connection",
  );
  presence.close();
});

test("cancelling or closing a connection discards a late PUT; invalid choices never make a request", async () => {
  const { ownerId, visits, presence } = editablePresence();
  await expect(
    presence.setOwn({ status: "dnd", dndEndTime: -1 }),
  ).rejects.toThrow();
  // @ts-expect-error An untyped caller cannot turn presence into an arbitrary user update.
  await expect(presence.setOwn({ status: "ooo" })).rejects.toThrow();
  await expect(
    // @ts-expect-error Only DND has a deadline.
    presence.setOwn({ status: "away", dndEndTime: 120 }),
  ).rejects.toThrow();
  expect(visits).toHaveLength(0);
  const controller = new AbortController();
  const cancelled = presence.setOwn({ status: "dnd" }, controller.signal);
  await flush();
  controller.abort();
  expect(visits[0].signal.aborted).toBe(true);
  visits[0].finish(row(ownerId));
  await expect(cancelled).rejects.toMatchObject({ name: "AbortError" });
  const pending = presence.setOwn({ status: "away" });
  await flush();
  presence.close();
  expect(visits[1].signal.aborted).toBe(true);
  visits[1].finish(row(ownerId, "away"));
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(presence.get(ownerId)).toBeUndefined();
  await expect(presence.setOwn({ status: "online" })).rejects.toBe(
    "unknown_connection",
  );
  expect(visits).toHaveLength(2);
});

test("an observed 401 retires the owner even when the requesting UI has cancelled", async () => {
  const { presence, ownerId, visits } = editablePresence();
  const changed = vi.fn();
  presence.watch([ownerId], changed);
  const controller = new AbortController();
  const pending = presence.setOwn({ status: "away" }, controller.signal);
  const refusal = expect(pending).rejects.toMatchObject({
    response: { status: 401 },
  });
  await flush();
  visits[0].finish({}, 401);
  controller.abort();
  await refusal;
  expect(changed).toHaveBeenCalledExactlyOnceWith("unauthorized");
  await expect(presence.setOwn({ status: "online" })).rejects.toBe(
    "unknown_connection",
  );
});

test("an older read still delivers the server's terminal 401 after a confirmed own write", async () => {
  const { presence, ownerId, visits } = editablePresence();
  const changed = vi.fn();
  presence.watch([ownerId], changed);
  presence.setActive(true);
  await flush();
  const update = presence.setOwn({ status: "away" });
  await flush();
  visits[1].finish(row(ownerId, "away"));
  await update;
  presence.setActive(false);
  expect(visits[0].signal.aborted).toBe(true);
  visits[0].finish({}, 401);
  await flush();
  expect(changed).toHaveBeenLastCalledWith("unauthorized");
  expect(presence.get(ownerId)).toBeUndefined();
});

test("a subscriber error cannot reject an acknowledged own write or skip other subscribers", async () => {
  const { presence, ownerId, visits } = editablePresence();
  const failure = Error("Broken subscriber");
  const report = vi.spyOn(console, "error").mockImplementation(() => {});
  const wrong = vi.fn(() => {
    throw failure;
  });
  const right = vi.fn();
  const stop = presence.watch([ownerId], wrong);
  presence.watch([ownerId], right);
  try {
    const pending = presence.setOwn({ status: "away" });
    const acknowledged = expect(pending).resolves.toMatchObject({
      userId: ownerId,
      status: "away",
    });
    await flush();
    visits[0].finish(row(ownerId, "away"));
    await acknowledged;
    expect(right).toHaveBeenCalledTimes(1);
    expect(presence.get(ownerId)?.status).toBe("away");
    expect(report).toHaveBeenCalledWith(
      "Mattermost presence subscriber failed.",
      failure,
    );
  } finally {
    stop();
    presence.close();
    report.mockRestore();
  }
});

test.each([undefined, 0])(
  "a DND deadline of %s keeps its exact wire shape",
  async (deadline) => {
    const { presence, ownerId, visits } = editablePresence();
    const pending = presence.setOwn({ status: "dnd", dndEndTime: deadline });
    await flush();
    expect(visits[0].body).toEqual({
      user_id: ownerId,
      status: "dnd",
      ...(deadline === undefined ? {} : { dnd_end_time: 0 }),
    });
    visits[0].finish({ ...row(ownerId), dnd_end_time: 0 });
    expect((await pending).dndEndTime).toBe(0);
    presence.close();
  },
);

test("a later read can see a cancelled write, and an already-started read cannot revive a closed account", async () => {
  const { presence, ownerId, visits } = editablePresence();
  const changed = vi.fn();
  presence.watch([ownerId], changed);
  presence.setActive(true);
  await flush();
  visits[0].finish([row(ownerId, "online")]);
  await flush();
  const controller = new AbortController();
  const pending = presence.setOwn({ status: "away" }, controller.signal);
  await flush();
  controller.abort();
  visits[1].finish(row(ownerId, "away"));
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(presence.get(ownerId)?.status).toBe("online");
  await vi.advanceTimersByTimeAsync(60_000);
  visits[2].finish([row(ownerId, "away")]);
  await flush();
  expect(presence.get(ownerId)?.status).toBe("away");
  await vi.advanceTimersByTimeAsync(60_000);
  presence.close();
  changed.mockClear();
  visits[3].finish([row(ownerId, "dnd")]);
  await flush();
  expect(presence.get(ownerId)).toBeUndefined();
  expect(changed).not.toHaveBeenCalled();
});

test("an explicit fresh read uses the existing slot and carries exactly the owner's ID", async () => {
  const { presence, ownerId, peerId, visits } = editablePresence();
  const watch = vi.fn();
  presence.watch([ownerId, peerId], watch);
  presence.setActive(true);
  await flush();
  const afterClick = presence.refreshOwn();
  await flush();
  expect(visits.map((visit) => visit.body)).toEqual([[ownerId, peerId]]);
  visits[0].finish([row(ownerId, "online"), row(peerId, "away")]);
  await flush();
  expect(visits[1]).toMatchObject({
    method: "POST",
    path: "/mm/api/v4/users/status/ids",
    body: [ownerId],
  });
  expect(presence.get(ownerId)?.status).toBe("online");
  expect(visits).toHaveLength(2);
  visits[1].finish([{ ...row(ownerId), dnd_end_time: 1700003700 }]);
  await expect(afterClick).resolves.toMatchObject({
    userId: ownerId,
    status: "dnd",
    dndEndTime: 1700003700,
  });
  expect(presence.get(peerId)?.status).toBe("away");
  expect(watch).toHaveBeenCalledTimes(2);
  presence.close();
});

test("an explicit read finishing after a newer PUT exposes only the latest confirmed owner row", async () => {
  const { presence, ownerId, visits } = editablePresence();
  const watch = vi.fn();
  presence.watch([ownerId], watch);
  const read = presence.refreshOwn();
  await flush();
  const write = presence.setOwn({ status: "away" });
  await flush();
  visits[1].finish(row(ownerId, "away"));
  await write;
  visits[0].finish([row(ownerId, "dnd")]);
  await expect(read).resolves.toMatchObject({
    userId: ownerId,
    status: "away",
  });
  expect(presence.get(ownerId)?.status).toBe("away");
  expect(watch).toHaveBeenCalledTimes(1);
  expect(visits.map((visit) => visit.method)).toEqual(["POST", "PUT"]);
  presence.close();
});

test("fresh presence rejects unavailable or foreign rows without replacing the last confirmed row", async () => {
  const { presence, ownerId, peerId, visits } = editablePresence();
  const initial = presence.setOwn({ status: "away" });
  await flush();
  visits[0].finish(row(ownerId, "away"));
  await initial;
  for (const [response, code] of [
    [[], 200],
    [[row(peerId, "online")], 200],
    [[row(ownerId), row(ownerId)], 200],
    [[{ ...row(ownerId), dnd_end_time: "invalid" }], 200],
    [{}, 503],
  ] as const) {
    const check = presence.refreshOwn();
    const rejected = expect(check).rejects.toThrow();
    await flush();
    visits.at(-1)?.finish(response, code);
    await rejected;
    expect(presence.get(ownerId)?.status).toBe("away");
  }
  expect(visits.map((visit) => visit.method)).toEqual([
    "PUT",
    "POST",
    "POST",
    "POST",
    "POST",
    "POST",
  ]);
  presence.close();
});

test("explicit read cancellation, even before a slot opens, cannot publish after cancellation or retirement", async () => {
  const { presence, ownerId, visits } = editablePresence();
  const watch = vi.fn();
  presence.watch([ownerId], watch);
  presence.setActive(true);
  await flush();
  const first = new AbortController();
  const queued = presence.refreshOwn(first.signal);
  await expect(presence.refreshOwn()).rejects.toThrow("already in progress");
  first.abort();
  await expect(queued).rejects.toMatchObject({ name: "AbortError" });
  expect(visits).toHaveLength(1);
  visits[0].finish([row(ownerId, "online")]);
  await flush();
  const second = new AbortController();
  const running = presence.refreshOwn(second.signal);
  await flush();
  expect(visits[1].signal.aborted).toBe(false);
  second.abort();
  await expect(running).rejects.toMatchObject({ name: "AbortError" });
  expect(visits[1].signal.aborted).toBe(true);
  const latest = presence.refreshOwn();
  await flush();
  expect(visits).toHaveLength(2);
  visits[1].finish([row(ownerId)]);
  await flush();
  expect(presence.get(ownerId)?.status).toBe("online");
  expect(visits[2].body).toEqual([ownerId]);
  presence.close();
  expect(visits[2].signal.aborted).toBe(true);
  await expect(presence.refreshOwn()).rejects.toBe("unknown_connection");
  await expect(latest).rejects.toMatchObject({ name: "AbortError" });
  visits[2].finish([row(ownerId, "away")]);
  await flush();
  expect(presence.get(ownerId)).toBeUndefined();
});

test("cache listeners see replacement and eviction without extending polling", async () => {
  const { presence, visits } = fixture();
  const changed = vi.fn(() => presence.get(id(1))?.status);
  const unsubscribe = presence.observeCache(id(1), changed);
  presence.setActive(true);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(visits).toHaveLength(0);
  const stop = presence.watch([id(1)], vi.fn());
  await flush();
  visits[0].reply([row(id(1))]);
  await flush();
  expect(changed).toHaveLastReturnedWith("dnd");
  await vi.advanceTimersByTimeAsync(60_000);
  visits[1].reply([]);
  await flush();
  expect(changed).toHaveLastReturnedWith(undefined);
  stop();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(visits).toHaveLength(2);
  unsubscribe();
  presence.close();
  expect(changed).toHaveBeenCalledTimes(2);
});
