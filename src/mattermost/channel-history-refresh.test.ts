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
test.each([1, 200, 201])(
  "a gap after %i same-time posts uses one signed overlapping page",
  async (cached) => {
    const postId = (i: number) => i.toString(36).padStart(26, "0");
    const above = postId(500);
    const known = Array.from({ length: cached }, (_, i) => postId(i + 1));
    const upper = known[cached - 1],
      missing = postId(495),
      lower = postId(496);
    const order = [above, ...known, missing, lower];
    const stamp = (id: string) =>
      id === above ? 101 : id === lower ? 90 : 100;
    const calls: number[][] = [];
    const { api, writer } = setup(async (input) => {
      const target = new URL(String(input));
      const before = target.searchParams.get("before");
      expect(before).toBe(above);
      const size = Number(target.searchParams.get("per_page"));
      const cursor = Number(target.searchParams.get("page"));
      calls.push([cursor, size]);
      const batch = order
        .filter((id) => stamp(id) < stamp(above))
        .slice(cursor * size, (cursor + 1) * size);
      return Response.json({
        order: batch,
        posts: Object.fromEntries(
          batch.map((id) => [
            id,
            { ...wire(id), create_at: stamp(id), update_at: stamp(id) },
          ]),
        ),
      });
    });
    await refreshChannelHistory(api, writer, {
      ...request,
      kind: "gap",
      postId: upper,
      upperTies: known,
      createAt: 100,
      before: above,
    });
    expect(calls).toEqual(
      cached === 1
        ? [[0, 200]]
        : [
            [0, 200],
            [1, 199],
          ],
    );
    const accepted = cached === 1 ? known : known.slice(199);
    expect(writer.store).toHaveBeenCalledExactlyOnceWith(
      17,
      expect.objectContaining({
        order: [...accepted, missing, lower],
        source: expect.objectContaining({
          kind: "focused",
          postId: accepted[0],
        }),
        nextPostId: undefined,
        prevPostId: undefined,
      }),
    );
  },
);

test("the signed gap page preserves a tied post ordered before the mounted boundary", async () => {
  const upper = "a".repeat(26),
    missing = "x".repeat(26),
    lower = "b".repeat(26);
  const order = [missing, upper, lower];
  const { api, writer } = setup(async () =>
    Response.json({
      order,
      posts: Object.fromEntries(
        order.map((id) => [
          id,
          { ...wire(id), create_at: id === lower ? 90 : 100 },
        ]),
      ),
    }),
  );
  await refreshChannelHistory(api, writer, {
    ...request,
    kind: "gap",
    postId: upper,
    upperTies: [upper],
    createAt: 100,
  });
  expect(writer.store).toHaveBeenCalledWith(
    17,
    expect.objectContaining({ order }),
  );
});

test("a gap search advances through a reordered cached-only page and keeps the exterior server cursor", async () => {
  const ties = Array.from({ length: 200 }, (_, i) =>
    (i + 1).toString(36).padStart(26, "0"),
  );
  const [upper] = ties;
  const missing = "m".repeat(26),
    lower = "l".repeat(26),
    extra = "e".repeat(26),
    older = "z".repeat(26);
  const middle = Array.from({ length: 195 }, (_, i) =>
    (210 + i).toString(36).padStart(26, "0"),
  );
  const rows = [...ties, missing, ...middle, lower, extra, older];
  const stamp = (id: string) =>
    id === lower ? 90 : id === extra ? 80 : id === older ? 70 : 100;
  const calls: number[][] = [];
  const { api, writer } = setup(async (input) => {
    const url = new URL(String(input));
    const page = Number(url.searchParams.get("page")),
      size = Number(url.searchParams.get("per_page"));
    calls.push([page, size]);
    const batch = rows.slice(page * size, (page + 1) * size);
    return Response.json({
      order: batch,
      posts: Object.fromEntries(
        batch.map((id) => [
          id,
          { ...wire(id), create_at: stamp(id), update_at: stamp(id) },
        ]),
      ),
      prev_post_id:
        rows.find((id) => stamp(id) < stamp(batch[batch.length - 1])) ?? "",
    });
  });
  await refreshChannelHistory(api, writer, {
    ...request,
    kind: "gap",
    postId: upper,
    createAt: 100,
    upperTies: ties,
  });
  expect(calls).toEqual([
    [0, 200],
    [1, 199],
  ]);
  expect(writer.store).toHaveBeenCalledExactlyOnceWith(
    17,
    expect.objectContaining({
      order: [ties[199], missing, ...middle, lower, extra],
      prevPostId: older,
      source: expect.objectContaining({ postId: ties[199] }),
    }),
  );
});

test("inconsistent signed offsets cannot join a gap using an unseen boundary", async () => {
  const ids = Array.from({ length: 200 }, (_, i) =>
    i.toString(36).padStart(26, "0"),
  );
  const { api, writer } = setup(async () =>
    Response.json({
      order: ids,
      posts: Object.fromEntries(ids.map((id) => [id, wire(id)])),
    }),
  );
  await expect(
    refreshChannelHistory(api, writer, {
      ...request,
      kind: "gap",
      postId: id,
      upperTies: [id],
      createAt: 10,
    }),
  ).rejects.toThrow("did not confirm");
  expect(writer.store).not.toHaveBeenCalled();
  expect(writer.cancel).toHaveBeenCalledExactlyOnceWith(17);
});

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
  await refreshChannelHistory(api, writer, unread, undefined, committed);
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
