import { expect, test, vi } from "vitest";
import { Configuration, PostsApi } from "../../vendor/mattermost/index.js";
import {
  type ChannelRefreshResult,
  refreshChannelHistory,
} from "./channel-history-refresh.ts";

const channelId = "c".repeat(26),
  id = "p".repeat(26);
const request = { kind: "latest", channelId, collapsedThreads: false } as const;
function wire(postId: string, props?: object) {
  return {
    id: postId,
    channel_id: channelId,
    user_id: "u".repeat(26),
    root_id: "",
    create_at: 10,
    update_at: 10,
    edit_at: 0,
    delete_at: 0,
    type: "",
    message: "content",
    hashtags: "",
    is_pinned: false,
    props,
  };
}
function response(props?: object) {
  return Response.json({
    order: [id],
    posts: { [id]: wire(id, props) },
    prev_post_id: "",
    next_post_id: "",
  });
}
function setup(fetchApi: typeof fetch) {
  const api = new PostsApi(
    new Configuration({ basePath: "https://team.example.test", fetchApi }),
  );
  const writer = {
    publishAfterCommit: <T>(operation: () => Promise<T>) => operation(),
    begin: vi.fn(async (_channel: string) => 17),
    store: vi.fn(
      async (
        _load: number,
        page: { changes: { id: string }[] },
      ): Promise<
        ChannelRefreshResult & { confirmed: string[]; withheld?: string[] }
      > => ({
        kind: "applied",
        confirmed: page.changes.map((post) => post.id),
      }),
    ),
    cancel: vi.fn(async (_load: number) => {}),
  };
  return { api, writer };
}
test("flat permalinks load the full thread and counted channel neighbors", async () => {
  const parent = "r".repeat(26);
  const { api, writer } = setup(async (url) => {
    const target = new URL(String(url));
    const thread = target.pathname.endsWith("/thread");
    expect(target.searchParams.get("skipFetchThreads")).toBe("false");
    return Response.json({
      order: thread ? [id, parent] : [],
      posts: thread
        ? {
            [parent]: {
              ...wire(parent),
              type: "system_displayname_change",
              reply_count: 1,
            },
            [id]: { ...wire(id), root_id: parent },
          }
        : {},
    });
  });
  await refreshChannelHistory(api, writer, {
    kind: "focused",
    postId: id,
    channelId,
    collapsedThreads: false,
  });
  expect(writer.store.mock.calls[0]?.[1].changes).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id, rootId: parent }),
      expect.objectContaining({
        id: parent,
        threadSummary: { replyCount: 1, lastReplyAt: 0, participantIds: null },
      }),
    ]),
  );
});

test("flat unread keeps its distant parent and counts for adjacent events", async () => {
  const parent = "r".repeat(26);
  const event = "e".repeat(26);
  const { api, writer } = setup(async (url) => {
    expect(new URL(String(url)).searchParams.get("skipFetchThreads")).toBe(
      "false",
    );
    return Response.json({
      order: [id, event],
      posts: {
        [id]: { ...wire(id), root_id: parent },
        [parent]: wire(parent),
        [event]: {
          ...wire(event),
          type: "system_displayname_change",
          reply_count: 2,
        },
      },
    });
  });
  await refreshChannelHistory(api, writer, {
    kind: "unread",
    older: 1,
    newer: 0,
    channelId,
    collapsedThreads: false,
  });
  expect(writer.store.mock.calls[0]?.[1]).toMatchObject({
    order: [id, event],
    changes: expect.arrayContaining([
      expect.objectContaining({ id: parent }),
      expect.objectContaining({
        id: event,
        threadSummary: { replyCount: 2, lastReplyAt: 0, participantIds: null },
      }),
    ]),
  });
});

test("retains the discussion count on a flat event loaded only by direct link", async () => {
  const { api, writer } = setup(async (url) => {
    const thread = String(url).includes("/thread");
    return Response.json({
      order: thread ? [id] : [],
      posts: thread
        ? {
            [id]: {
              ...wire(id),
              type: "system_displayname_change",
              reply_count: 1,
            },
          }
        : {},
    });
  });
  await refreshChannelHistory(
    api,
    writer,
    { kind: "focused", postId: id, channelId, collapsedThreads: false },
    new AbortController().signal,
  );
  expect(writer.store.mock.calls[0]?.[1].changes).toContainEqual(
    expect.objectContaining({
      id,
      threadSummary: { replyCount: 1, lastReplyAt: 0, participantIds: null },
    }),
  );
});

function gate<T>() {
  let resolve!: (value: T) => void;
  const pending = new Promise<T>((finish) => {
    resolve = finish;
  });
  return { pending, resolve };
}

test("waits for the native revision before HTTP and snapshots the requested channel", async () => {
  const token = gate<number>(),
    sent = vi.fn<typeof fetch>(async () => response());
  const { api, writer } = setup(sent);
  writer.begin.mockImplementation(() => token.pending);
  writer.store.mockResolvedValueOnce({ kind: "superseded", confirmed: [] });
  const query = { ...request, channelId };
  const observe = vi.fn();
  const operation = refreshChannelHistory(
    api,
    writer,
    query,
    undefined,
    observe,
  );
  query.channelId = "z".repeat(26);
  expect(sent).not.toHaveBeenCalled();
  token.resolve(53);
  await expect(operation).resolves.toEqual({ kind: "superseded" });
  expect(observe).not.toHaveBeenCalled();
  expect(writer.begin).toHaveBeenCalledWith(channelId);
  expect(writer.store).toHaveBeenCalledWith(
    53,
    expect.objectContaining({
      channelId,
      source: { kind: "latest" },
      order: [id],
    }),
  );
  expect(writer.cancel).not.toHaveBeenCalled();
});

test.each([
  { channelCutoff: 0, parentId: "r".repeat(26) },
  { channelCutoff: 30, parentId: undefined },
])(
  "publishes the resolved thread scope and channel cutoff $channelCutoff for a limited focus",
  async ({ channelCutoff, parentId }) => {
    const { api, writer } = setup(async (url) =>
      Response.json({
        order: [],
        posts: {},
        prev_post_id: "",
        next_post_id: "",
        first_inaccessible_post_time: String(url).includes("/thread")
          ? 120
          : channelCutoff,
      }),
    );
    const rootId = parentId ?? id;
    const committed = vi.fn();
    writer.store.mockResolvedValueOnce({
      kind: "inaccessible",
      confirmed: [],
      firstInaccessiblePostTime: 120,
    });
    await expect(
      refreshChannelHistory(
        api,
        writer,
        { ...request, kind: "focused", postId: id, parentId },
        undefined,
        committed,
      ),
    ).resolves.toEqual({
      kind: "inaccessible",
      firstInaccessiblePostTime: 120,
      channelCutoff,
    });
    expect(committed).toHaveBeenCalledWith([], undefined, [
      ...(channelCutoff ? [{ kind: "cutoff", time: channelCutoff }] : []),
      { kind: "cutoff", rootId, time: 120 },
    ]);
    expect(writer.store).toHaveBeenCalledWith(
      17,
      expect.objectContaining({
        firstInaccessiblePostTime: channelCutoff,
        source: {
          kind: "focused",
          postId: id,
          threadRootId: parentId ?? id,
          threadCutoff: 120,
        },
      }),
    );
  },
);

test("a cancelled outstanding ticket is released even when native begin completes late", async () => {
  const token = gate<number>(),
    sent = vi.fn<typeof fetch>(async () => response());
  const { api, writer } = setup(sent);
  writer.begin.mockImplementation(() => token.pending);
  const controller = new AbortController();
  const operation = refreshChannelHistory(
    api,
    writer,
    request,
    controller.signal,
  );
  const reason = Error("left this channel");
  controller.abort(reason);
  token.resolve(19);
  await expect(operation).rejects.toBe(reason);
  expect(writer.cancel).toHaveBeenCalledWith(19);
  expect(sent).not.toHaveBeenCalled();
});

test("a webhook page received after cancellation never reaches storage", async () => {
  const started = gate<void>(),
    delayed = gate<Response>();
  const { api, writer } = setup(async () => {
    started.resolve();
    return delayed.pending;
  });
  const controller = new AbortController();
  const operation = refreshChannelHistory(
    api,
    writer,
    request,
    controller.signal,
  );
  await started.pending;
  const reason = Error("changed channel");
  controller.abort(reason);
  delayed.resolve(response({ from_webhook: "true" }));
  await expect(operation).rejects.toBe(reason);
  expect(writer.cancel).toHaveBeenCalledWith(17);
  expect(writer.store).not.toHaveBeenCalled();
});

test("failed focus cancels the two sibling HTTP reads and stores no part of the page", async () => {
  const started = gate<void>(),
    failThread = gate<Response>(),
    signals: AbortSignal[] = [];
  const { api, writer } = setup(async (input, init) => {
    const req = new Request(input, init);
    signals.push(req.signal);
    if (signals.length === 3) started.resolve();
    if (new URL(req.url).pathname.endsWith("/thread")) {
      expect(new URL(req.url).searchParams.get("perPage")).toBe("60");
      return failThread.pending;
    }
    return new Promise<Response>((_, reject) =>
      req.signal.addEventListener("abort", () => reject(req.signal.reason), {
        once: true,
      }),
    );
  });
  const operation = refreshChannelHistory(api, writer, {
    ...request,
    kind: "focused",
    postId: id,
  });
  await started.pending;
  failThread.resolve(Response.json({ message: "removed" }, { status: 404 }));
  await expect(operation).rejects.toMatchObject({ response: { status: 404 } });
  expect(signals).toHaveLength(3);
  expect(signals.every((signal) => signal.aborted)).toBe(true);
  expect(writer.cancel).toHaveBeenCalledOnce();
  expect(writer.store).not.toHaveBeenCalled();
});

test.each(
  (["focused", "after"] as const).flatMap((kind) => [
    { kind, newer: "", extendsTail: true },
    { kind, newer: "h".repeat(26), extendsTail: false },
    { kind, newer: undefined, extendsTail: false },
  ]),
)(
  "a committed $kind page publishes forward order ($newer)",
  async ({ kind, newer, extendsTail }) => {
    const newest = "z".repeat(26);
    const observe = vi.fn();
    const { api, writer } = setup(async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/thread")) return response();
      if (url.searchParams.has("after"))
        return Response.json({
          order: [newest],
          posts: {
            [newest]: { ...wire(newest), create_at: 20, update_at: 20 },
          },
          prev_post_id: id,
          next_post_id: newer,
        });
      expect(url.searchParams.get("before")).toBe(id);
      return Response.json({ order: [], posts: {}, next_post_id: id });
    });
    await expect(
      refreshChannelHistory(
        api,
        writer,
        { ...request, kind, postId: id, perPage: 1 },
        undefined,
        observe,
      ),
    ).resolves.toEqual({ kind: "applied" });
    expect(writer.store).toHaveBeenCalledOnce();
    expect(observe).toHaveBeenCalledExactlyOnceWith(
      expect.arrayContaining([
        expect.objectContaining({ kind: "save", id: newest }),
      ]),
      kind === "after" ? [newest] : extendsTail ? [newest, id] : undefined,
    );
  },
);

test("focus combines versioned observations before submitting a single history window", async () => {
  const reply = "r".repeat(26);
  const malformed = "m".repeat(26);
  const confirmed = "w".repeat(26);
  const removed = "d".repeat(26);
  const webhook = { from_webhook: "true" };
  const invalid = { from_webhook: "unexpected" };
  const ai = {
    ai_generated_by: "u".repeat(26),
    ai_generated_by_username: "fixture",
  };
  const { api, writer } = setup(async (input) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/thread")) {
      return Response.json({
        order: [id, reply],
        posts: {
          [id]: {
            ...wire(id, { ...webhook, ...ai }),
            update_at: 30,
            message: "latest root",
            metadata: { priority: { priority: "important" } },
          },
          [reply]: { ...wire(reply, webhook), root_id: id, update_at: 20 },
          [confirmed]: wire(confirmed, webhook),
          [malformed]: wire(malformed, webhook),
          [removed]: { ...wire(removed, webhook), update_at: 30 },
        },
      });
    }
    if (url.searchParams.has("after")) {
      return Response.json({
        order: [reply],
        posts: {
          [reply]: { ...wire(reply), root_id: id, update_at: 12 },
          [confirmed]: wire(confirmed, invalid),
        },
      });
    }
    return Response.json({
      order: [removed],
      posts: {
        [id]: {
          ...wire(id, { ai_generated_by_username: "incomplete" }),
          update_at: 30,
          message: "latest root",
        },
        [reply]: { ...wire(reply), root_id: id, update_at: 17 },
        [confirmed]: wire(confirmed),
        [malformed]: { ...wire(malformed, invalid), update_at: 11 },
        [removed]: { ...wire(removed), delete_at: 15, update_at: 15 },
      },
    });
  });
  await expect(
    refreshChannelHistory(api, writer, {
      ...request,
      kind: "focused",
      postId: id,
    }),
  ).resolves.toEqual({ kind: "applied" });
  expect(writer.store).toHaveBeenCalledExactlyOnceWith(
    17,
    expect.objectContaining({
      order: [reply, id, removed],
      changes: [
        expect.objectContaining({
          kind: "save",
          id: reply,
          updateAt: 20,
          fromWebhook: true,
        }),
        expect.objectContaining({
          kind: "save",
          id: confirmed,
          updateAt: 10,
          fromWebhook: true,
        }),
        expect.objectContaining({
          kind: "save",
          id,
          updateAt: 30,
          message: "latest root",
          fromWebhook: true,
          displayPriority: "important",
          aiAttribution: {
            kind: "source",
            userId: ai.ai_generated_by,
            hasUsername: true,
          },
        }),
        expect.objectContaining({
          kind: "save",
          id: malformed,
          updateAt: 11,
          fromWebhook: true,
        }),
        { kind: "remove", id: removed, channelId },
      ],
    }),
  );
});

test("invalid input stops before reserving and malformed responses release the ticket", async () => {
  const { api, writer } = setup(async () =>
    Response.json({ order: [id], posts: {} }),
  );
  await expect(
    refreshChannelHistory(api, writer, { ...request, perPage: 201 }),
  ).rejects.toThrow(RangeError);
  await expect(
    refreshChannelHistory(api, writer, {
      ...request,
      kind: "after",
      postId: "bad",
    }),
  ).rejects.toThrow(TypeError);
  await expect(
    refreshChannelHistory(api, writer, { ...request, kind: "since", since: 0 }),
  ).rejects.toThrow(RangeError);
  expect(writer.begin).not.toHaveBeenCalled();
  await expect(refreshChannelHistory(api, writer, request)).rejects.toThrow(
    TypeError,
  );
  expect(writer.cancel).toHaveBeenCalledOnce();
  expect(writer.store).not.toHaveBeenCalled();
});

test("the submitted transaction returns its own result after HTTP cancellation", async () => {
  const entered = gate<void>(),
    committed = gate<ChannelRefreshResult & { confirmed: string[] }>();
  const removed = "r".repeat(26);
  const { api, writer } = setup(async () =>
    Response.json({
      order: [id],
      posts: { [id]: wire(id), [removed]: { ...wire(removed), delete_at: 20 } },
    }),
  );
  writer.store.mockImplementationOnce(() => {
    entered.resolve();
    return committed.pending;
  });
  const controller = new AbortController();
  const observe = vi.fn();
  const operation = refreshChannelHistory(
    api,
    writer,
    request,
    controller.signal,
    observe,
  );
  await entered.pending;
  expect(observe).not.toHaveBeenCalled();
  controller.abort("after submission");
  committed.resolve({ kind: "applied", confirmed: [id, removed] });
  await expect(operation).resolves.toEqual({ kind: "applied" });
  expect(writer.cancel).not.toHaveBeenCalled();
  expect(observe).toHaveBeenCalledExactlyOnceWith(
    [
      expect.objectContaining({ kind: "save", id, channelId }),
      { kind: "remove", id: removed, channelId },
    ],
    [id],
  );
});

test("a superseded cutoff asks subscribers to reread SQLite without publishing the stale page", async () => {
  const { api, writer } = setup(async () =>
    Response.json({
      order: [id],
      posts: { [id]: wire(id) },
      first_inaccessible_post_time: 20,
    }),
  );
  writer.store.mockResolvedValueOnce({ kind: "superseded", confirmed: [] });
  const committed = vi.fn();
  await expect(
    refreshChannelHistory(api, writer, request, undefined, committed),
  ).resolves.toEqual({ kind: "superseded" });
  expect(committed).toHaveBeenCalledExactlyOnceWith([]);
});

test.each(["applied", "superseded"] as const)(
  "publishes exact withheld IDs from the %s unread transaction",
  async (kind) => {
    const { api, writer } = setup(async () =>
      Response.json({
        order: [],
        posts: {},
        first_inaccessible_post_time: 150,
      }),
    );
    writer.store.mockResolvedValueOnce({ kind, confirmed: [], withheld: [id] });
    const committed = vi.fn();
    await refreshChannelHistory(
      api,
      writer,
      {
        kind: "unread",
        channelId,
        collapsedThreads: false,
        older: 1,
        newer: 1,
      },
      undefined,
      committed,
    );
    expect(committed.mock.calls.map((call) => [call[0], call[2]])).toEqual([
      [
        [],
        [
          { kind: "body", postId: id },
          ...(kind === "applied" ? [{ kind: "cutoff", time: 150 }] : []),
        ],
      ],
    ]);
  },
);

test("keeps a confirmed history cutoff even when an empty recent page leaves SQLite unchanged", async () => {
  const { api, writer } = setup(async () =>
    Response.json({ order: [], posts: {}, first_inaccessible_post_time: 20 }),
  );
  await expect(refreshChannelHistory(api, writer, request)).resolves.toEqual({
    kind: "applied",
    firstInaccessiblePostTime: 20,
  });
  expect(writer.store).toHaveBeenCalledWith(
    17,
    expect.objectContaining({ order: [], firstInaccessiblePostTime: 20 }),
  );
});

test("signed unread context keeps both edges and sends only observed tail order", async () => {
  const before = "b".repeat(26);
  const after = "a".repeat(26);
  const { api, writer } = setup(async (input, init) => {
    const url = new URL(new Request(input, init).url);
    expect(url.pathname).toBe(
      `/api/v4/users/me/channels/${channelId}/posts/unread`,
    );
    expect(url.searchParams.get("limit_before")).toBe("3");
    expect(url.searchParams.get("limit_after")).toBe("2");
    expect(url.searchParams.get("collapsedThreads")).toBe("true");
    return Response.json({
      order: [id],
      posts: { [id]: wire(id) },
      prev_post_id: before,
      next_post_id: after,
    });
  });
  const committed = vi.fn();
  const unread = {
    ...request,
    kind: "unread",
    collapsedThreads: true,
    newer: 1,
    older: 3,
  } as const;
  await expect(
    refreshChannelHistory(api, writer, unread, undefined, committed),
  ).resolves.toEqual({ kind: "applied" });
  expect(writer.store).toHaveBeenCalledWith(
    17,
    expect.objectContaining({
      source: { kind: "unread" },
      order: [id],
      prevPostId: before,
      nextPostId: after,
    }),
  );
  expect(committed).toHaveBeenCalledWith(expect.any(Array), undefined);
  for (const [older, newer] of [
    [-1, 0],
    [100, 100],
    [0, 0.5],
  ]) {
    await expect(
      refreshChannelHistory(api, writer, { ...unread, older, newer }),
    ).rejects.toThrow(RangeError);
  }
  expect(writer.begin).toHaveBeenCalledTimes(1);
});

test.each(["", "a".repeat(26)])(
  "an own-post opening overlaps the split timestamp even with next cursor %j",
  async (next) => {
    const me = "m".repeat(26),
      previous = "b".repeat(26),
      peer = "n".repeat(26),
      later = "z".repeat(26);
    const ownAt = (postId: string, at: number) => ({
      ...wire(postId),
      user_id: me,
      create_at: at,
      update_at: at,
    });
    const rows = [
      ownAt(previous, 130),
      ownAt(id, 131),
      { ...wire(peer), create_at: 131, update_at: 131 },
      { ...wire(later), create_at: 200, update_at: 200 },
    ];
    const { api, writer } = setup(async (input) => {
      const url = new URL(String(input));
      const after = url.searchParams.get("after");
      const seen = after
        ? rows.filter(
            (row) =>
              row.create_at >
              (rows.find((x) => x.id === after)?.create_at ?? Infinity),
          )
        : rows.slice(0, 2);
      return Response.json({
        order: seen.map((x) => x.id).reverse(),
        posts: Object.fromEntries(seen.map((x) => [x.id, x])),
        next_post_id: after ? "" : next,
        prev_post_id: "",
      });
    });
    const visit = { userId: me, lastViewedAt: 100 };
    const result = await refreshChannelHistory(api, writer, {
      ...request,
      kind: "unread",
      older: 1,
      newer: 1,
      visit,
    });
    expect(result).toEqual({
      kind: "applied",
      continueAfter: { postId: previous, createAt: 130 },
    });
    if (result.kind !== "applied" || !result.continueAfter)
      throw Error("Missing overlap");
    await expect(
      refreshChannelHistory(api, writer, {
        ...request,
        kind: "after",
        postId: result.continueAfter.postId,
        visit,
      }),
    ).resolves.toEqual({ kind: "applied" });
    expect(
      writer.store.mock.lastCall?.[1].changes.map((row) => row.id),
    ).toContain(peer);
  },
);

test.each([true, false])(
  "a full one-timestamp signed opening stops with peer=%s",
  async (hasPeer) => {
    const me = "m".repeat(26);
    const { api, writer } = setup(async () =>
      Response.json({
        order: [id],
        posts: {
          [id]: { ...wire(id), user_id: hasPeer ? "u".repeat(26) : me },
        },
        next_post_id: "a".repeat(26),
        prev_post_id: "",
      }),
    );
    const result = await refreshChannelHistory(api, writer, {
      ...request,
      kind: "unread",
      older: 0,
      newer: 0,
      visit: { userId: me, lastViewedAt: 5 },
    });
    expect(result).toEqual(
      hasPeer ? { kind: "applied" } : { kind: "applied", continueAfter: null },
    );
  },
);

test("a superseded page publishes the independently confirmed body without moving the cursor", async () => {
  const withheld = "x".repeat(26);
  const { api, writer } = setup(async () =>
    Response.json({
      order: [id, withheld],
      posts: { [id]: wire(id), [withheld]: wire(withheld) },
      first_inaccessible_post_time: 5,
    }),
  );
  writer.store.mockResolvedValueOnce({ kind: "superseded", confirmed: [id] });
  const received = vi.fn();
  const emoji = vi.fn((posts: Iterable<{ id?: string }>) =>
    Array.from(posts, (p) => p.id),
  );
  await expect(
    refreshChannelHistory(api, writer, request, undefined, received, emoji),
  ).resolves.toEqual({ kind: "superseded" });
  expect(received).toHaveBeenCalledExactlyOnceWith(
    [expect.objectContaining({ id })],
    undefined,
  );
  expect(emoji.mock.results[0].value).toEqual([id]);
});

test("a superseded since page publishes its committed deletion without moving the cursor", async () => {
  const { api, writer } = setup(async () =>
    Response.json({
      order: [id],
      posts: { [id]: { ...wire(id), update_at: 20, delete_at: 20 } },
    }),
  );
  writer.store.mockResolvedValueOnce({ kind: "superseded", confirmed: [id] });
  const committed = vi.fn();
  await expect(
    refreshChannelHistory(
      api,
      writer,
      {
        channelId,
        collapsedThreads: false,
        kind: "since",
        since: 1,
      },
      undefined,
      committed,
    ),
  ).resolves.toEqual({ kind: "superseded" });
  expect(committed).toHaveBeenCalledExactlyOnceWith(
    [{ kind: "remove", id, channelId }],
    undefined,
  );
});
