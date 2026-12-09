import { expect, test, vi } from "vitest";
import { accountHistorySync } from "./account-history-sync.ts";
import type {
  ChannelRefreshRequest,
  HistoryPageReceipt,
} from "./channel-history-refresh.ts";
import type { HistoryPostAddress } from "./channel-post-event-history.ts";

function fixture(initial: number | null = null) {
  const lifetime = new AbortController();
  const channelId = "c".repeat(26),
    rootId = "r".repeat(26),
    teamId = "t".repeat(26);
  const address = { rootId, teamId, channelId, collapsedThreads: true };
  type Row = HistoryPostAddress & { revision: string };
  const pending = new Map<string, Row>();
  let version = 0,
    mark = initial === null ? null : { updated: initial, ids: [] as string[] };
  const store = {
    queue: vi.fn(async (changes: HistoryPostAddress[]) => {
      version++;
      for (const r of changes)
        pending.set(r.postId, { ...r, revision: String(version) });
      return String(version);
    }),
    pending: vi.fn(async (except: string[]) =>
      [...pending.values()].filter((r) => !except.includes(r.channelId)),
    ),
    finish: vi.fn(async (row: Row) => {
      if (pending.get(row.postId)?.revision === row.revision)
        pending.delete(row.postId);
    }),
    retain: vi.fn(async () => {}),
    forget: vi.fn(async () => {
      pending.clear();
      mark = null;
    }),
    checkpoint: vi.fn(async () => mark),
    advance: vi.fn(
      async (
        _c: string,
        _m: boolean,
        expected: typeof mark,
        updated: NonNullable<typeof mark>,
      ) => {
        if (expected !== mark) return false;
        mark = updated;
        return true;
      },
    ),
    members: vi.fn(async () => []),
  };
  const owner = {
    following: vi.fn(async () => false),
    catalog: vi.fn(async () => ({
      collapsed: true,
      channels: new Map([[channelId, teamId]]),
      threads: new Map([[rootId, address]]),
    })),
    page: vi.fn(
      async (q: ChannelRefreshRequest): Promise<HistoryPageReceipt> => ({
        order: [] as string[],
        changes: [],
        oldest: 100,
        updated: q.kind === "since" ? 0 : 100,
        limited: false,
      }),
    ),
    tail: vi.fn(async (): Promise<string | undefined> => undefined),
    post: vi.fn(async () => ({
      result: { kind: "applied" as const },
      changes: [],
    })),
    verifyPost: vi.fn(async () => {}),
    thread: vi.fn(async () => {}),
    cancel: vi.fn(),
  };
  const sync = accountHistorySync(store, owner, lifetime.signal);
  const created = (id: string) => ({
    channelId,
    rootId,
    postId: id.padStart(26, "0"),
    kind: "created" as const,
    audience: { mentioned: false, following: true },
    notification: {},
  });
  return {
    sync,
    owner,
    store,
    address,
    lifetime,
    created,
    channelId,
    rootId,
    pending,
  };
}
test("disconnected receipts survive until the channel and subscription catalog is confirmed", async () => {
  const { sync, owner, store, address, created, channelId, lifetime, pending } =
    fixture(150);
  const rows = [created("1"), created("2")];
  await sync.notice({ kind: "posts", changes: rows });
  expect(store.queue).toHaveBeenCalledOnce();
  expect(owner.post).not.toHaveBeenCalled();
  sync.online(true);
  await vi.waitFor(() => expect(pending.size).toBe(0));
  expect(owner.post).toHaveBeenCalledOnce();
  expect(owner.thread.mock.calls).toContainEqual([address, true]);
  expect(owner.page.mock.calls.map(([q]) => q.kind)).toEqual([]);
  await sync.notice({
    kind: "followedThreadsChanged",
    change: "updated",
    address: { channelId, threadId: address.rootId },
  });
  await vi.waitFor(() => expect(owner.thread.mock.calls.length).toBe(2));
  lifetime.abort();
});

test("the open view receives the signed journal result for its actual event", async () => {
  const { sync, owner, created, lifetime } = fixture(100);
  const event = created("3");
  const { readEventReceipt } = await import("./channel-event-receipts.ts");
  await sync.notice({ kind: "posts", changes: [event] });
  const result = readEventReceipt([event], lifetime.signal);
  expect(result).toBeDefined();
  sync.online(true);
  await expect(result).resolves.toMatchObject({ result: { kind: "applied" } });
  expect(owner.post).toHaveBeenCalledOnce();
  lifetime.abort();
});
