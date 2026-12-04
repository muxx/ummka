import { afterEach, expect, test, vi } from "vitest";
import { desktopAccountConnections } from "./desktop-account-connections.ts";
import {
  getCurrentAccountId,
  openAccountRestConnection,
} from "./native-rest.ts";

vi.mock("./native-rest.ts", () => ({
  getCurrentAccountId: vi.fn(),
  openAccountRestConnection: vi.fn(),
}));
afterEach(() => vi.resetAllMocks());
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((accept, fail) => {
    resolve = accept;
    reject = fail;
  });
  return { promise, resolve, reject };
}

type Account = Awaited<ReturnType<typeof openAccountRestConnection>>;
test("the active view and background server each have one reader until sign-out or shutdown", async () => {
  const events = new Map<string, Parameters<Account["observeChannelEvents"]>>();
  const stops = new Map<string, ReturnType<typeof vi.fn>>();
  vi.mocked(getCurrentAccountId).mockResolvedValue("recipient");
  vi.mocked(openAccountRestConnection).mockImplementation(async (server) => {
    const owner = new AbortController();
    const close = vi.fn(async () => owner.abort());
    stops.set(server, close);
    return {
      lifetime: owner.signal,
      close,
      observeChannelEvents: (
        ...args: Parameters<Account["observeChannelEvents"]>
      ) => {
        events.set(server, args);
        return new Promise<void>((resolve) =>
          args[1].addEventListener("abort", () => resolve(), { once: true }),
        );
      },
    } as unknown as Account;
  });
  const listener = { opened: vi.fn(), notice: vi.fn(), closed: vi.fn() };
  const pool = desktopAccountConnections(listener);
  pool.reconcile(["north", "south"], "north", true);
  const north = await pool.acquire("north", "recipient");
  const owner = new AbortController();
  const view = vi.fn(async () => {});
  const observing = north.observeChannelEvents(view, owner.signal);
  await vi.waitFor(() => expect(events.size).toBe(2));
  await events.get("south")?.[0](
    { kind: "reconcile" },
    new AbortController().signal,
  );
  expect(listener.notice.mock.calls.at(-1)?.[0].serverUrl).toBe("south");
  owner.abort();
  await observing;
  await north.close();
  const south = await pool.acquire("south", "recipient");
  expect(openAccountRestConnection).toHaveBeenCalledTimes(2);
  expect(stops.get("north")).not.toHaveBeenCalled();
  pool.reconcile(["south"], "south", true);
  expect(stops.get("north")).toHaveBeenCalledOnce();
  pool.close();
  await south.close();
  expect(stops.get("south")).toHaveBeenCalledOnce();
});

test("replacing a saved login while it opens discards the old reader", async () => {
  const opening = deferred<Account>();
  const retired = new AbortController();
  const old = {
    lifetime: retired.signal,
    close: vi.fn(async () => retired.abort()),
    observeChannelEvents: vi.fn(),
  };
  const current = new AbortController();
  const next = {
    lifetime: current.signal,
    close: vi.fn(async () => current.abort()),
    observeChannelEvents: vi.fn(() => new Promise<void>(() => {})),
  };
  vi.mocked(openAccountRestConnection)
    .mockReturnValueOnce(opening.promise)
    .mockResolvedValueOnce(next as unknown as Account);
  const listener = { opened: vi.fn(), notice: vi.fn(), closed: vi.fn() };
  const pool = desktopAccountConnections(listener);
  const previous = pool
    .acquire("north", "first")
    .catch((error: unknown) => error);
  const active = await pool.acquire("north", "second");
  opening.resolve(old as unknown as Account);
  expect(await previous).toMatchObject({ name: "AbortError" });
  expect(old.observeChannelEvents).not.toHaveBeenCalled();
  expect(old.close).toHaveBeenCalledOnce();
  expect(listener.opened).toHaveBeenCalledTimes(1);
  expect(listener.opened.mock.calls[0][0].userId).toBe("second");
  pool.close();
  await active.close();
  expect(next.close).toHaveBeenCalledOnce();
});

test("dismounting a channel view during delivery preserves the background receipt", async () => {
  const owner = new AbortController();
  let deliver!: Parameters<Account["observeChannelEvents"]>[0];
  vi.mocked(openAccountRestConnection).mockResolvedValue({
    lifetime: owner.signal,
    close: async () => owner.abort(),
    observeChannelEvents: (apply: typeof deliver) => {
      deliver = apply;
      return new Promise<void>(() => {});
    },
  } as unknown as Account);
  const listener = { opened: vi.fn(), notice: vi.fn(), closed: vi.fn() };
  const pool = desktopAccountConnections(listener);
  const active = await pool.acquire("north", "first");
  const scope = new AbortController();
  const started = deferred<void>();
  const interrupted = deferred<void>();
  const watching = active.observeChannelEvents(async (notice) => {
    if (notice.kind === "reconcile") return;
    started.resolve();
    await interrupted.promise;
  }, scope.signal);
  const receipt = deliver({ kind: "posts", changes: [] }, owner.signal);
  await started.promise;
  scope.abort();
  interrupted.reject(scope.signal.reason);
  await receipt;
  await watching;
  expect(listener.notice).toHaveBeenCalledOnce();
  await active.close();
  pool.close();
});
