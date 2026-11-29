import { invoke } from "@tauri-apps/api/core";
import { afterEach, expect, test, vi } from "vitest";
import { PostsApi } from "../../vendor/mattermost/index.js";
import { channelPostChange } from "./channel-post-records.ts";
import type { LocalPost } from "./local-history.ts";
import { openAccountRestConnection } from "./native-rest.ts";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const ipc = vi.mocked(invoke);
const accountId = "a".repeat(26);
const channelId = "c".repeat(26);
const target = {
  id: "p".repeat(26),
  userId: accountId,
  channelId,
  rootId: null,
};
const serverUrl = "https://chat.example.test";

afterEach(() => {
  ipc.mockReset();
  vi.restoreAllMocks();
});

function post(message: string, updateAt: number) {
  return {
    ...target,
    rootId: "",
    message,
    updateAt,
    editAt: updateAt,
    createAt: 1,
    deleteAt: 0,
    type: "",
    hashtags: "",
    isPinned: false,
  };
}

function local(message: string, updateAt: number): LocalPost {
  const row = channelPostChange(channelId, target.id, post(message, updateAt));
  if (row.kind !== "save") throw Error("Expected a published post");
  const { kind, ...saved } = row;
  return saved;
}

function confirm<T>(body: T) {
  return { raw: Response.json(body), value: async () => body };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function fixture(
  failCommit = false,
  afterOwnCommit?: () => Promise<void>,
) {
  let saved: LocalPost | null = local("cached", 1);
  let deleted = false;
  ipc.mockImplementation(async (command, args) => {
    switch (command) {
      case "open_rest_connection":
        return 17;
      case "begin_own_post_history_change":
      case "begin_channel_history_load":
        return 21;
      case "cancel_channel_history_load":
      case "close_rest_connection":
        return undefined;
      case "read_saved_post":
        return saved;
      case "store_channel_history_changes": {
        const [row] = (
          args as { changes: ReturnType<typeof channelPostChange>[] }
        ).changes;
        if (row.channelId !== channelId)
          return { kind: "applied", changes: [row] };
        if (row.kind === "remove") {
          deleted = true;
          saved = null;
          return { kind: "applied", changes: [row] };
        }
        if (!deleted && (!saved || row.updateAt > saved.updateAt)) saved = row;
        return {
          kind: "applied",
          changes: saved ? [{ ...saved, kind: "save" }] : [],
        };
      }
      case "store_own_post_history_change": {
        if (failCommit) throw "history_storage_unavailable";
        const row = (args as { change: ReturnType<typeof channelPostChange> })
          .change;
        if (row.kind === "save") {
          if (!deleted && (!saved || row.updateAt > saved.updateAt))
            saved = row;
          const result = saved
            ? { kind: "current", post: saved }
            : { kind: "unavailable" };
          await afterOwnCommit?.();
          return result;
        }
        saved = null;
        return { kind: "removed" };
      }
      default:
        throw Error(`Unexpected IPC: ${command}`);
    }
  });
  const account = await openAccountRestConnection(serverUrl, accountId);
  const updates: Array<{ changes: unknown; saved: Promise<LocalPost | null> }> =
    [];
  account.subscribeToChannelHistory(channelId, (_signal, changes) => {
    updates.push({
      changes,
      saved: account.readSavedPost(channelId, target.id),
    });
  });
  return { account, updates };
}

test.each(["edited", "deleted"] as const)(
  "a delayed HTTP commit callback cannot publish after a newer %s event",
  async (kind) => {
    const committed = deferred<void>();
    const deliver = deferred<void>();
    const { account, updates } = await fixture(false, () => {
      committed.resolve();
      return deliver.promise;
    });
    const write = vi
      .spyOn(PostsApi.prototype, "patchPostRaw")
      .mockResolvedValue(confirm(post("first client", 2)));
    vi.spyOn(PostsApi.prototype, "getPost").mockResolvedValue(
      post("other client", 3),
    );
    const pending = account.editOwnPostMessage(target, "first client");
    await committed.promise;
    await expect(
      account.readSavedPost(channelId, target.id),
    ).resolves.toMatchObject({
      message: "first client",
    });
    const observed = account.applyChannelPostEvents(
      channelId,
      [{ kind, channelId, postId: target.id, rootId: null }],
      new AbortController().signal,
    );
    // This independent channel must commit while the first HTTP callback is held.
    const other = "h".repeat(26);
    const otherPost = "o".repeat(26);
    expect(
      await account.applyChannelPostEvents(
        other,
        [
          {
            kind: "deleted",
            channelId: other,
            postId: otherPost,
            rootId: null,
          },
        ],
        new AbortController().signal,
      ),
    ).toMatchObject({ result: { kind: "applied" } });
    deliver.resolve();
    await Promise.all([pending, observed]);
    expect(updates.flatMap(({ changes }) => changes)).toEqual([
      expect.objectContaining({ kind: "save", message: "first client" }),
      kind === "edited"
        ? expect.objectContaining({ kind: "save", message: "other client" })
        : { kind: "remove", id: target.id, channelId },
    ]);
    expect(write).toHaveBeenCalledOnce();
  },
);

test("an edit and a deletion are stored before observers reread without any WebSocket event", async () => {
  const { account, updates } = await fixture();
  const put = vi
    .spyOn(PostsApi.prototype, "patchPostRaw")
    .mockResolvedValue(confirm(post("confirmed", 2)));
  const remove = vi
    .spyOn(PostsApi.prototype, "deletePostRaw")
    .mockResolvedValue(confirm({ status: "OK" }));
  await account.editOwnPostMessage(target, "confirmed");
  expect(updates).toHaveLength(1);
  await expect(updates[0].saved).resolves.toMatchObject({
    message: "confirmed",
    updateAt: 2,
  });
  await account.deleteOwnPost(target);
  expect(updates).toHaveLength(2);
  await expect(updates[1].saved).resolves.toBeNull();
  expect(put).toHaveBeenCalledOnce();
  expect(remove).toHaveBeenCalledOnce();
});

test.each([1, 2])(
  "a WebSocket read with updateAt %s publishes the persisted HTTP version",
  async (updateAt) => {
    const { account, updates } = await fixture();
    vi.spyOn(PostsApi.prototype, "patchPostRaw").mockResolvedValue(
      confirm(post("first client", 2)),
    );
    vi.spyOn(PostsApi.prototype, "getPost").mockResolvedValue(
      post("stale event body", updateAt),
    );
    await account.editOwnPostMessage(target, "first client");
    const result = await account.applyChannelPostEvents(
      channelId,
      [{ kind: "edited", channelId, postId: target.id, rootId: null }],
      new AbortController().signal,
    );
    expect(result.changes).toEqual([
      expect.objectContaining({
        kind: "save",
        message: "first client",
        updateAt: 2,
      }),
    ]);
    expect(updates.flatMap(({ changes }) => changes)).toEqual([
      expect.objectContaining({ message: "first client" }),
      expect.objectContaining({ message: "first client" }),
    ]);
  },
);

test("only the typed address goes to native when a full LocalPost is supplied", async () => {
  const { account } = await fixture();
  const write = vi
    .spyOn(PostsApi.prototype, "patchPostRaw")
    .mockResolvedValue(confirm(post("confirmed", 2)));
  await account.editOwnPostMessage(local("cached", 1), "confirmed");
  expect(ipc).toHaveBeenCalledWith("begin_own_post_history_change", {
    rid: 17,
    target,
  });
  await expect(
    account.editOwnPostMessage({ ...target, rootId: "" }, "invalid root"),
  ).rejects.toThrow(TypeError);
  await expect(
    account.editOwnPostMessage(
      { ...target, rootId: target.id },
      "invalid root",
    ),
  ).rejects.toThrow(TypeError);
  expect(write).toHaveBeenCalledOnce();
  expect(
    ipc.mock.calls.filter(
      ([method]) => method === "begin_own_post_history_change",
    ),
  ).toHaveLength(1);
});

test.each(["newer", "equal", "deleted"] as const)(
  "an edit confirmation never publishes the old response after a %s WebSocket observation",
  async (observed) => {
    const { account, updates } = await fixture();
    const written = deferred<ReturnType<typeof post>>();
    const sent = deferred<void>();
    vi.spyOn(PostsApi.prototype, "patchPostRaw").mockImplementationOnce(
      async () => {
        sent.resolve();
        return confirm(await written.promise);
      },
    );
    vi.spyOn(PostsApi.prototype, "getPost").mockResolvedValue(
      post("other client", observed === "equal" ? 2 : 3),
    );
    const pending = account.editOwnPostMessage(target, "first client");
    await sent.promise;
    await account.applyChannelPostEvents(
      channelId,
      [
        {
          kind: observed === "deleted" ? "deleted" : "edited",
          channelId,
          postId: target.id,
          rootId: null,
        },
      ],
      new AbortController().signal,
    );
    written.resolve(post("first client", 2));
    if (observed === "deleted") {
      await expect(pending).rejects.toMatchObject({
        name: "ConfirmedPostHistoryError",
      });
      expect(updates.flatMap(({ changes }) => changes)).toEqual([
        { kind: "remove", id: target.id, channelId },
      ]);
      await expect(
        account.readSavedPost(channelId, target.id),
      ).resolves.toBeNull();
    } else {
      await expect(pending).resolves.toMatchObject({ message: "other client" });
      for (const { saved } of updates)
        await expect(saved).resolves.toMatchObject({ message: "other client" });
      expect(updates.flatMap(({ changes }) => changes)).not.toContainEqual(
        expect.objectContaining({ message: "first client" }),
      );
    }
  },
);

test("a confirmed edit that cannot be saved can be distinguished from loss of the HTTP response", async () => {
  const { account, updates } = await fixture(true);
  const interrupted = new Error("Response lost");
  const write = vi
    .spyOn(PostsApi.prototype, "patchPostRaw")
    .mockResolvedValueOnce(confirm(post("confirmed", 2)))
    .mockRejectedValueOnce(interrupted);
  await expect(
    account.editOwnPostMessage(target, "confirmed"),
  ).rejects.toMatchObject({
    name: "ConfirmedPostHistoryError",
    cause: "history_storage_unavailable",
  });
  expect(write).toHaveBeenCalledTimes(1);
  expect(updates).toEqual([]);
  await expect(account.editOwnPostMessage(target, "another edit")).rejects.toBe(
    interrupted,
  );
  expect(write).toHaveBeenCalledTimes(2);
  expect(
    ipc.mock.calls.filter(
      ([method]) => method === "store_own_post_history_change",
    ),
  ).toHaveLength(1);
  expect(
    ipc.mock.calls.filter(
      ([method]) => method === "cancel_channel_history_load",
    ),
  ).toHaveLength(2);
  await expect(
    account.readSavedPost(channelId, target.id),
  ).resolves.toMatchObject({ message: "cached" });
});

test("a response with a different address never reaches SQLite", async () => {
  const { account, updates } = await fixture();
  vi.spyOn(PostsApi.prototype, "patchPostRaw").mockResolvedValue(
    confirm({ ...post("wrong thread", 2), rootId: "r".repeat(26) }),
  );
  await expect(account.editOwnPostMessage(target, "reply")).rejects.toThrow(
    "different published post",
  );
  expect(ipc.mock.calls.map(([method]) => method)).not.toContain(
    "store_own_post_history_change",
  );
  expect(updates).toEqual([]);
});
