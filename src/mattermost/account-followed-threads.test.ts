import { invoke } from "@tauri-apps/api/core";
import { afterEach, expect, test, vi } from "vitest";
import {
  Configuration,
  JSONApiResponse,
  PostFromJSON,
  PostsApi,
  ResponseError,
  ThreadsApi,
  type UserThreads,
  UserThreadsFromJSON,
} from "../../vendor/mattermost/index.js";
import { applyOpenChannelEvents } from "../channels/open-channel-events.ts";
import { openThreadInbox } from "../channels/thread-inbox.ts";
import { accountFollowedThreads } from "./account-followed-threads.ts";
import { openAccountRestConnection } from "./native-rest.ts";

const team = "t".repeat(26),
  channel = "c".repeat(26),
  user = "u".repeat(26);
const first = "a".repeat(26),
  second = "b".repeat(26),
  before = "z".repeat(26);
const query = { teamId: team, unread: false };
const zero = {
  total: 0,
  total_unread_threads: 0,
  total_unread_mentions: 0,
  total_unread_urgent_mentions: 0,
};
function thread(id: string, time = 73) {
  return {
    id,
    reply_count: 0,
    unread_replies: 0,
    unread_mentions: 0,
    last_reply_at: time,
    last_viewed_at: 0,
    delete_at: 0,
    is_urgent: false,
    participants: [{ id: user, username: "fixture" }],
    post: {
      id,
      user_id: user,
      channel_id: channel,
      root_id: "",
      message: "",
      type: "",
      create_at: 70,
      update_at: 70,
      edit_at: 0,
      delete_at: 0,
      hashtags: "",
      is_pinned: false,
    },
  };
}
function fixture() {
  const fetchApi = vi.fn<typeof fetch>();
  const account = accountFollowedThreads(
    new Configuration({ basePath: "https://example.test/sub", fetchApi }),
    (read) => read(),
  );
  return { fetchApi, account };
}
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(invoke).mockReset();
});

test("reads one signed page in server order, including ties, zero activity and an empty visible message", async () => {
  const { fetchApi, account } = fixture();
  const signal = new AbortController().signal;
  fetchApi.mockResolvedValueOnce(
    Response.json({ ...zero, threads: [thread(first, 0), thread(second, 0)] }),
  );
  const page = await account.readFollowedThreads(
    { ...query, unread: true, before, perPage: 2 },
    signal,
  );
  expect(page.items.map((item) => item.id)).toEqual([first, second]);
  expect(page.nextBefore).toBe(second);
  expect(page.items[0]).toMatchObject({
    id: first,
    post: { id: first, channelId: channel, rootId: null, message: "" },
    participantIds: [user],
    lastReplyAt: 0,
    unreadReplies: 0,
  });
  expect(page.items[0].post).not.toHaveProperty("reactions");
  expect(page).not.toHaveProperty("total");
  const [input, init] = fetchApi.mock.calls[0];
  const url = new URL(String(input));
  expect(url.pathname).toBe(`/sub/api/v4/users/me/teams/${team}/threads`);
  expect(Object.fromEntries(url.searchParams)).toEqual({
    before,
    per_page: "2",
    extended: "true",
    threadsOnly: "true",
    unread: "true",
  });
  expect(init).toMatchObject({ method: "GET", signal });
  fetchApi.mockResolvedValueOnce(Response.json({ ...zero, threads: [] }));
  expect(
    await account.readFollowedThreads({ ...query, before: second }),
  ).toEqual({ items: [], nextBefore: null });
  expect(
    new URL(String(fetchApi.mock.calls[1][0])).searchParams.get("per_page"),
  ).toBe("25");
});
test("keeps missing or deleted root content unavailable without losing its cursor or the next row", async () => {
  const { fetchApi, account } = fixture();
  const root = thread(first);
  for (const changed of [
    { ...root, post: null },
    { ...root, delete_at: 95, post: { ...root.post, message: "old" } },
    { ...root, post: { ...root.post, message: "old", delete_at: 95 } },
  ]) {
    fetchApi.mockResolvedValueOnce(
      Response.json({ ...zero, threads: [changed, thread(second, 38)] }),
    );
    const page = await account.readFollowedThreads(query);
    expect(page.items[0].post).toBeNull();
    expect(page.items[1].post?.id).toBe(second);
    expect(page.nextBefore).toBeNull();
    expect(page.items[0].participantIds).toEqual([user]);
  }
});
test("reads all four real totals with no unread filter and distinguishes a zero total from a page", async () => {
  const { fetchApi, account } = fixture();
  const raw = {
    total: 38,
    total_unread_threads: 7,
    total_unread_mentions: 23,
    total_unread_urgent_mentions: 4,
  };
  fetchApi.mockResolvedValueOnce(Response.json({ ...raw, threads: null }));
  expect(await account.readFollowedThreadTotals(team)).toEqual({
    total: 38,
    totalUnreadThreads: 7,
    totalUnreadMentions: 23,
    totalUnreadUrgentMentions: 4,
  });
  expect(
    Object.fromEntries(new URL(String(fetchApi.mock.calls[0][0])).searchParams),
  ).toEqual({ totalsOnly: "true" });
  fetchApi.mockResolvedValueOnce(Response.json({ ...zero, threads: null }));
  expect((await account.readFollowedThreadTotals(team)).total).toBe(0);
  for (const value of [
    { ...raw, threads: [] },
    { ...raw, threads: null, total: -1 },
    { ...raw, threads: null, total_unread_mentions: 0.5 },
    { ...raw, threads: null, total_unread_threads: null },
  ]) {
    fetchApi.mockResolvedValueOnce(Response.json(value));
    await expect(account.readFollowedThreadTotals(team)).rejects.toThrow(
      TypeError,
    );
  }
});
test("rejects a broken page instead of returning its valid prefix", async () => {
  const { fetchApi, account } = fixture(),
    a = thread(first),
    b = thread(second);
  for (const threads of [
    [a, a],
    [a, { ...b, id: before }],
    [a, thread(second, 100)],
    [a, { ...b, participants: [{ id: "broken" }] }],
    [a, { ...b, unread_replies: -1 }],
    [a, { ...b, reply_count: null }],
    [a, { ...b, is_urgent: "true" }],
    [a, { ...b, post: { ...b.post, id: first } }],
    [a, { ...b, post: { ...b.post, root_id: first } }],
    [a, { ...b, post: { ...b.post, channel_id: "" } }],
    [a, { ...b, post: { ...b.post, user_id: "bad" } }],
    null,
  ]) {
    fetchApi.mockResolvedValueOnce(Response.json({ ...zero, threads }));
    await expect(
      account.readFollowedThreads({ ...query, before }),
    ).rejects.toThrow(TypeError);
  }
  fetchApi.mockResolvedValueOnce(Response.json({ ...zero, threads: [a, b] }));
  await expect(
    account.readFollowedThreads({ ...query, perPage: 1 }),
  ).rejects.toThrow(TypeError);
});
test("refuses invalid inputs before transport and passes server and network errors through", async () => {
  const { fetchApi, account } = fixture();
  for (const changed of [
    { teamId: "fake" },
    { before: "" },
    { perPage: 0 },
    { perPage: 201 },
    { perPage: 1.5 },
  ]) {
    await expect(
      account.readFollowedThreads({ ...query, ...changed }),
    ).rejects.toThrow();
  }
  await expect(account.readFollowedThreadTotals("fake")).rejects.toThrow(
    TypeError,
  );
  const controller = new AbortController();
  controller.abort(new Error("Changed team"));
  await expect(
    account.readFollowedThreads(query, controller.signal),
  ).rejects.toBe(controller.signal.reason);
  await expect(
    account.readFollowedThreadTotals(team, controller.signal),
  ).rejects.toBe(controller.signal.reason);
  expect(fetchApi).not.toHaveBeenCalled();
  fetchApi.mockResolvedValueOnce(new Response("", { status: 403 }));
  await expect(account.readFollowedThreads(query)).rejects.toBeInstanceOf(
    ResponseError,
  );
  const offline = new Error("offline");
  vi.spyOn(ThreadsApi.prototype, "getUserThreads").mockRejectedValueOnce(
    offline,
  );
  await expect(account.readFollowedThreadTotals(team)).rejects.toBe(offline);
});
test.each(["page", "totals"] as const)(
  "an aborted or closed account cannot publish a late %s",
  async (kind) => {
    for (const closed of [true, false]) {
      vi.mocked(invoke).mockResolvedValueOnce(41);
      const account = await openAccountRestConnection(
        "https://example.test/sub",
        user,
      );
      const controller = new AbortController(),
        signal = controller.signal;
      let finish!: (result: UserThreads) => void;
      const pending = new Promise<UserThreads>((resolve) => {
        finish = resolve;
      });
      vi.spyOn(ThreadsApi.prototype, "getUserThreads").mockReturnValueOnce(
        pending,
      );
      const read =
        kind === "page"
          ? account.readFollowedThreads(query, signal)
          : account.readFollowedThreadTotals(team, signal);
      if (closed) await account.close();
      else controller.abort(new Error("Left list"));
      finish({
        threads: kind === "page" ? [] : null,
        total: 0,
        totalUnreadThreads: 0,
        totalUnreadMentions: 0,
        totalUnreadUrgentMentions: 0,
      });
      await expect(read).rejects.toBe(closed ? "cancelled" : signal.reason);
      if (!closed) await account.close();
      await expect(account.readFollowedThreads(query)).rejects.toBe(
        "unknown_connection",
      );
    }
  },
);

test("keeps thread-list display fields separate from a complete integration-card observation", async () => {
  const { account, fetchApi } = fixture();
  const raw = thread(first);
  fetchApi.mockResolvedValueOnce(
    Response.json({
      ...zero,
      threads: [
        {
          ...raw,
          post: {
            ...raw.post,
            props: {
              attachments: [
                { title: "Published check", context: "secret" },
                { text: "**Second** result" },
                null,
              ],
            },
            file_ids: [second],
          },
        },
      ],
    }),
  );
  const { items } = await account.readFollowedThreads(query);
  expect(items[0].post?.excerptCards).toEqual([
    { title: "Published check" },
    { text: "**Second** result" },
  ]);
  expect(items[0].post?.cards).toBeUndefined();
  expect(items[0].post?.attachments).toEqual({ fileIds: [second] });
  expect(fetchApi).toHaveBeenCalledTimes(1);
});

test("an account reopens thread previews through a single local history check", async () => {
  const raw = UserThreadsFromJSON({
    ...zero,
    threads: [thread(first), thread(second)],
  });
  vi.spyOn(ThreadsApi.prototype, "getUserThreads").mockResolvedValue(raw);
  vi.mocked(invoke)
    .mockResolvedValueOnce(470)
    .mockResolvedValueOnce({
      [first]: {
        ...raw.threads?.[0].post,
        rootId: null,
        messageSource: null,
        message: "Body confirmed in history",
      },
      [second]: null,
    });
  const account = await openAccountRestConnection(
    "https://chat.example.test/sub",
    user,
  );
  const page = await account.readFollowedThreads({ ...query, perPage: 2 });
  expect(invoke).toHaveBeenLastCalledWith("check_thread_previews", {
    rid: 470,
    previews: [first, second].map((id) => ({
      id,
      channelId: channel,
      createAt: 70,
      updateAt: 70,
    })),
  });
  expect(page.items[0].post).toMatchObject({
    id: first,
    message: "Body confirmed in history",
  });
  expect(page.items[1]).toMatchObject({
    id: second,
    post: null,
    limitedChannel: channel,
  });
  expect(page.nextBefore).toBe(second);
  await account.close();
});

test.each([false, true])(
  "a cutoff checks a mounted or just checked list root without another list read (held: %s)",
  async (held) => {
    const raw = UserThreadsFromJSON({ ...zero, threads: [thread(first)] });
    const read = vi
      .spyOn(ThreadsApi.prototype, "getUserThreads")
      .mockResolvedValue(raw);
    const recent = vi
      .spyOn(PostsApi.prototype, "getPostsForChannel")
      .mockResolvedValue({
        order: [],
        posts: {},
        firstInaccessiblePostTime: 80,
      });
    let finish!: () => void;
    const checked = new Promise<Record<string, null>>((resolve) => {
      finish = () => resolve({});
    });
    const store = vi
      .mocked(invoke)
      .mockImplementation(async (command, args) => {
        if (
          command === "open_rest_connection" ||
          command === "begin_channel_history_load"
        )
          return 470;
        if (command === "check_thread_previews") return held ? checked : {};
        if (command === "store_channel_history_page") {
          const expected = {
            id: first,
            channelId: channel,
            createAt: 70,
            updateAt: 70,
          };
          expect(args).toMatchObject({ page: { mountedPreviews: [expected] } });
          return {
            kind: "applied",
            confirmed: [],
            previewAccess: {
              channelId: channel,
              threadId: null,
              bodies: { [first]: null },
            },
          };
        }
      });
    const account = await openAccountRestConnection(
      "https://chat.example.test/sub",
      user,
    );
    const inbox = openThreadInbox(
      account,
      team,
      account.subscribeToChannelHistory,
    );
    try {
      const opening = inbox.show("followed");
      await vi.waitFor(() =>
        expect(store).toHaveBeenCalledWith(
          "check_thread_previews",
          expect.anything(),
        ),
      );
      if (!held) {
        await opening;
        expect(inbox.getSnapshot().page.rows?.[0].post?.id).toBe(first);
      }
      const limit = account.refreshChannelHistory({
        kind: "latest",
        channelId: channel,
        collapsedThreads: false,
      });
      await vi.waitFor(() => expect(recent).toHaveBeenCalledTimes(1));
      finish();
      await Promise.all([opening, limit]);
      expect(inbox.getSnapshot().page.rows?.[0].post).toBeNull();
      expect(inbox.isRootLimited(first)).toBe(true);
      expect(read.mock.calls.filter(([q]) => !q.totalsOnly)).toHaveLength(1);
    } finally {
      finish();
      inbox.close();
      await account.close();
    }
  },
);

test("an edited-post archive finishing after a newer page leaves the recovered root visible", async () => {
  const post = PostFromJSON({ ...thread(first).post, message: "Recovered" });
  vi.spyOn(PostsApi.prototype, "getPost").mockRejectedValueOnce(
    new ResponseError(
      new Response(null, {
        status: 403,
        headers: { "First-Inaccessible-Post-Time": "1" },
      }),
    ),
  );
  const readPage = vi
    .spyOn(PostsApi.prototype, "getPostsForChannel")
    .mockResolvedValue({
      order: [first],
      posts: { [first]: post },
    });
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const store = vi.mocked(invoke).mockImplementation(async (command) => {
    if (
      command === "open_rest_connection" ||
      command === "begin_channel_history_load"
    )
      return 471;
    if (command === "store_channel_history_changes") {
      await held;
      return { kind: "applied", changes: [], confirmed: [], archived: [first] };
    }
    if (command === "store_channel_history_page")
      return { kind: "applied", confirmed: [first] };
  });
  const account = await openAccountRestConnection(
    "https://chat.example.test/sub",
    user,
  );
  const updates: string[] = [];
  const unsubscribe = account.subscribeToChannelHistory(
    channel,
    (_source, changes, _order, _dispatch, _reaction, access) => {
      for (const restriction of access ?? [])
        if (restriction.kind === "body" && restriction.postId === first)
          updates.push("hidden");
      for (const row of changes ?? [])
        if (row.id === first && row.kind === "save") updates.push(row.message);
    },
  );
  try {
    const event = applyOpenChannelEvents(
      account,
      {
        channelId: channel,
        collapsedThreads: true,
        page: null,
        visibleIds: [first],
        thread: null,
        onHistoryAccess: () => updates.push("hidden"),
      },
      {
        kind: "posts",
        changes: [
          { kind: "edited", channelId: channel, postId: first, rootId: null },
        ],
      },
      new AbortController().signal,
    );
    await vi.waitFor(() =>
      expect(store).toHaveBeenCalledWith(
        "store_channel_history_changes",
        expect.anything(),
      ),
    );
    const restored = account.refreshChannelHistory({
      kind: "latest",
      channelId: channel,
      collapsedThreads: true,
    });
    await vi.waitFor(() => expect(readPage).toHaveBeenCalledOnce());
    release();
    await Promise.all([event, restored]);
    expect(updates).toEqual(["hidden", "Recovered"]);
  } finally {
    release();
    unsubscribe();
    await account.close();
  }
});

test("only a confirmed local unfollow refreshes the account's unread totals", async () => {
  const changed = vi.fn();
  const config = new Configuration({
    basePath: "https://team.test",
    fetchApi: vi
      .fn()
      .mockResolvedValueOnce(Response.json({ status: "OK" }))
      .mockResolvedValueOnce(Response.json({ status: "bad" })),
  });
  const account = accountFollowedThreads(config, (work) => work(), changed);
  const post = { id: "p".repeat(26), rootId: null };
  await account.setThreadFollowing(team, post, false);
  await expect(account.setThreadFollowing(team, post, false)).rejects.toThrow(
    "confirm",
  );
  expect(changed).toHaveBeenCalledOnce();
  expect(changed).toHaveBeenCalledWith(undefined, post.id);
});

test("only a checked first page saves inbox order and revisions, without preview content", async () => {
  const raw = UserThreadsFromJSON({
    ...zero,
    threads: [thread(first), thread(second)],
  });
  vi.spyOn(ThreadsApi.prototype, "getUserThreads").mockResolvedValue(raw);
  const operations: unknown[] = [];
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "open_rest_connection") return 471;
    if (command === "check_thread_previews") return { [second]: null };
    if (command === "thread_inbox_history") {
      expect(args).toMatchObject({ rid: 471, teamId: team });
      operations.push((args as Record<string, unknown>).operation);
      return { kind: "pending", token: "test" };
    }
  });
  const account = await openAccountRestConnection(
    "https://chat.example.test/sub",
    user,
  );
  const signal = new AbortController().signal;
  const publish = vi.fn();
  await account.publishFollowedThreads({ ...query, before }, signal, publish);
  await account.publishFollowedThreads(
    { ...query, perPage: 2 },
    signal,
    publish,
  );
  await account.readFollowedThreads(query);
  const page = await account.publishFollowedThreads(query, signal, publish);
  expect(publish).toHaveBeenCalledWith(page.items);
  await account.close();
  expect(operations).toEqual([
    { kind: "begin", unread: false },
    {
      kind: "publish",
      unread: false,
      token: "test",
      rows: [
        {
          id: first,
          channelId: channel,
          createAt: 70,
          updateAt: 70,
          participantIds: [user],
          lastViewedAt: 0,
          lastReplyAt: 73,
          replyCount: 0,
          unreadReplies: 0,
          unreadMentions: 0,
          isUrgent: false,
        },
      ],
    },
  ]);
});

test.each([
  "saved",
  "missing",
  "failed",
  "interrupted",
  "closed",
  "removed",
  "unrelated",
])(
  "a %s native snapshot is optional and scoped to the open account",
  async (kind) => {
    const items = [{ id: first }];
    let finish!: () => void;
    const wait = new Promise<void>((resolve) => {
      finish = resolve;
    });
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "open_rest_connection") return 471;
      if (command === "thread_inbox_history") {
        await wait;
        if (kind === "failed") throw Error("database unavailable");
        return kind === "missing" ? { kind } : { kind: "saved", items };
      }
    });
    const account = await openAccountRestConnection(
      "https://chat.example.test/sub",
      user,
    );
    const controller = new AbortController();
    const show = vi.fn();
    const reading = account.inboxHistory.restore(
      { ...query, unread: true },
      controller.signal,
      show,
    );
    await vi.waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("thread_inbox_history", {
        rid: 471,
        teamId: team,
        operation: { kind: "read", unread: true },
      }),
    );
    if (kind === "interrupted") controller.abort();
    if (kind === "removed" || kind === "unrelated")
      account.inboxHistory.clear(null, kind === "removed" ? first : second);
    const closing = kind === "closed" ? account.close() : undefined;
    finish();
    await reading;
    if (kind === "saved" || kind === "unrelated")
      expect(show).toHaveBeenCalledWith(items);
    else expect(show).not.toHaveBeenCalled();
    await (closing ?? account.close());
  },
);

test("closing the account drains a confirmed read queued behind a snapshot", async () => {
  let release!: () => void;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const order: string[] = [];
  vi.mocked(invoke).mockImplementation(async (cmd, args) => {
    if (cmd === "open_rest_connection") return 471;
    if (cmd === "close_rest_connection") order.push("closed");
    if (cmd === "thread_inbox_history") {
      const { operation } = args as { operation: { kind: string } };
      order.push(operation.kind);
      if (operation.kind === "read") await hold;
      return { kind: "applied" };
    }
  });
  const account = await openAccountRestConnection(
    "https://chat.example.test/sub",
    user,
  );
  vi.spyOn(
    ThreadsApi.prototype,
    "updateThreadsReadForUserRaw",
  ).mockResolvedValue(new JSONApiResponse(Response.json({ status: "OK" })));
  const read = account.inboxHistory.restore(query, account.lifetime, vi.fn());
  await vi.waitFor(() => expect(order).toEqual(["read"]));
  await account.markTeamThreadsRead(team);
  const closing = account.close();
  expect(order).toEqual(["read"]);
  release();
  await Promise.all([read, closing]);
  expect(order).toEqual(["read", "clear", "closed"]);
});
