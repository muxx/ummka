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
