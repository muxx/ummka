import { invoke } from "@tauri-apps/api/core";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  type Emoji,
  EmojiApi,
  type Post,
  PostsApi,
  ResponseError,
} from "../../vendor/mattermost/index.js";
import { openAccountRestConnection } from "./native-rest.ts";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const ipc = vi.mocked(invoke);
const origin = "https://test.example";
const channelId = "c".repeat(26);
const root = "p".repeat(26);
const reply = "r".repeat(26);
const userId = "u".repeat(26);
const secondUser = "v".repeat(26);
const name = "aurora_night";
const secondName = "aurora2";
const unknown = "old_history";
const firstId = "e".repeat(26);
const secondId = "f".repeat(26);
const nextId = "n".repeat(26);

function metadata(id: string, name: string, time = 1): Emoji {
  return {
    id,
    name,
    creatorId: userId,
    createAt: time,
    updateAt: time,
    deleteAt: 0,
  };
}

function post(
  id: string,
  rootId: string,
  at: number,
  emojis: Emoji[] = [],
): Post {
  return {
    id,
    channelId,
    rootId,
    userId,
    createAt: at,
    updateAt: at,
    editAt: 0,
    deleteAt: 0,
    type: "",
    hashtags: "",
    isPinned: false,
    message: emojis.length ? `Published :${emojis[0].name}:` : "Published",
    metadata: { emojis },
  };
}

beforeEach(() => {
  ipc.mockReset();
  ipc.mockImplementation(async (command, args) => {
    const payload = args as {
      userId?: string;
      page?: { source: { kind: string }; changes: { id: string }[] };
    };
    if (command === "open_rest_connection")
      return payload.userId === userId ? 1 : 2;
    if (
      command === "begin_channel_history_load" ||
      command === "begin_cached_post_observation"
    )
      return 41;
    if (
      command === "close_rest_connection" ||
      command === "cancel_channel_history_load"
    )
      return undefined;
    if (command === "grant_image_source") return "registered";
    if (command === "revoke_image_source") return undefined;
    if (command === "image_source_result")
      return { status: 404, picture: null };
    if (command === "finish_cached_post_observation")
      return { kind: "uncached" };
    if (command === "store_channel_history_page") {
      const page = payload.page;
      if (!page) throw new Error("History publication did not provide a page");
      for (const data of page.changes) {
        expect(data).not.toHaveProperty("metadata");
        expect(data).not.toHaveProperty("emojis");
      }
      return page.source.kind === "thread"
        ? {
            kind: "thread",
            confirmed: page.changes.map((post) => post.id),
            cards: page.changes.map(() => null),
            reactions: page.changes.map(() => null),
            acknowledgements: page.changes.map(() => null),
          }
        : { kind: "applied", confirmed: page.changes.map((post) => post.id) };
    }
    throw new Error(`Unexpected signed IPC command ${command}`);
  });
});
afterEach(() => vi.restoreAllMocks());

function latest() {
  return { kind: "latest", channelId, collapsedThreads: false } as const;
}

function imageResponse(body: string) {
  const raw = new Response(body, { headers: { "Content-Type": "image/png" } });
  return {
    raw,
    value: async () =>
      new File([await raw.blob()], "fixture.png", { type: "image/png" }),
  };
}

test("ordinary signed channel and reply pages share known IDs with an exact post and issue no name requests", async () => {
  const timeline = vi
    .spyOn(PostsApi.prototype, "getPostsForChannel")
    .mockResolvedValue({
      order: [root],
      posts: { [root]: post(root, "", 10, [metadata(firstId, name)]) },
    });
  const thread = vi
    .spyOn(PostsApi.prototype, "getPostThread")
    .mockResolvedValue({
      order: [root, reply],
      hasNext: false,
      posts: {
        [root]: post(root, "", 10, [metadata(firstId, name)]),
        [reply]: post(reply, root, 11, [metadata(secondId, secondName)]),
      },
    });
  const exact = vi
    .spyOn(PostsApi.prototype, "getPost")
    .mockResolvedValue(post(reply, root, 11, [metadata(secondId, secondName)]));
  const byName = vi.spyOn(EmojiApi.prototype, "getEmojiByName");
  const images = vi
    .spyOn(EmojiApi.prototype, "getEmojiImageRaw")
    .mockImplementation(async ({ emojiId }) => imageResponse(emojiId));
  const account = await openAccountRestConnection(origin, userId);
  try {
    await expect(account.refreshChannelHistory(latest())).resolves.toEqual({
      kind: "applied",
    });
    expect(byName).not.toHaveBeenCalled();
    expect(images).not.toHaveBeenCalled();

    await expect(
      account.readThreadPage({
        channelId,
        rootId: root,
        collapsedThreads: false,
        direction: "down",
      }),
    ).resolves.toMatchObject({ kind: "page", replies: [{ id: reply }] });
    await expect(account.readPostAnchor(reply)).resolves.toMatchObject({
      post: { id: reply },
    });
    const visible = await Promise.all(
      [name, name, secondName].map(async (token) => {
        const id = await account.readPublishedCustomEmojiId(token);
        expect(id).toBeDefined();
        if (!id) throw new Error("An already confirmed image is unavailable");
        return account.readCustomEmojiImage(id);
      }),
    );
    expect(visible.map((result) => result.kind)).toEqual([
      "found",
      "found",
      "found",
    ]);
    expect(timeline).toHaveBeenCalledOnce();
    expect(thread).toHaveBeenCalledOnce();
    expect(exact).toHaveBeenCalledOnce();
    expect(byName).not.toHaveBeenCalled();
    expect(images.mock.calls.map(([query]) => query.emojiId).sort()).toEqual([
      firstId,
      secondId,
    ]);
  } finally {
    await account.close();
  }
});

test("signed post metadata wins over a held lookup and raw mutation lookups still reach the server", async () => {
  let complete!: (emoji: Emoji) => void;
  const held = new Promise<Emoji>((resolve) => {
    complete = resolve;
  });
  const byName = vi
    .spyOn(EmojiApi.prototype, "getEmojiByName")
    .mockReturnValueOnce(held)
    .mockResolvedValueOnce(metadata(nextId, unknown, 20));
  vi.spyOn(PostsApi.prototype, "getPostsForChannel").mockResolvedValue({
    order: [root],
    posts: { [root]: post(root, "", 10, [metadata(nextId, unknown, 20)]) },
  });
  const account = await openAccountRestConnection(origin, userId);
  try {
    const first = account.readPublishedCustomEmojiId(unknown);
    const another = account.readPublishedCustomEmojiId(unknown);
    expect(byName).toHaveBeenCalledOnce();
    await account.refreshChannelHistory(latest());
    await expect(account.readPublishedCustomEmojiId(unknown)).resolves.toBe(
      nextId,
    );

    complete(metadata(firstId, unknown));
    await expect(first).resolves.toBe(nextId);
    await expect(another).resolves.toBe(nextId);
    expect(byName).toHaveBeenCalledOnce();
    await expect(account.readCustomEmoji(unknown)).resolves.toMatchObject({
      kind: "found",
      emoji: { id: nextId },
    });
    expect(byName).toHaveBeenCalledTimes(2);
  } finally {
    await account.close();
  }
});

test("a late display result from a retired signed account cannot seed a different login", async () => {
  let complete!: (emoji: Emoji) => void;
  const held = new Promise<Emoji>((resolve) => {
    complete = resolve;
  });
  const byName = vi
    .spyOn(EmojiApi.prototype, "getEmojiByName")
    .mockReturnValueOnce(held)
    .mockResolvedValueOnce(metadata(nextId, name));
  const old = await openAccountRestConnection(origin, userId);
  const pending = old.readPublishedCustomEmojiId(name);
  const rejection = expect(pending).rejects.toBe("cancelled");
  await old.close();
  await rejection;
  const options = byName.mock.calls[0]?.[1];
  expect(typeof options === "object" && options.signal?.aborted).toBe(true);

  const current = await openAccountRestConnection(origin, secondUser);
  try {
    await expect(current.readPublishedCustomEmojiId(name)).resolves.toBe(
      nextId,
    );
    complete(metadata(firstId, name));
    await held;
    await expect(current.readPublishedCustomEmojiId(name)).resolves.toBe(
      nextId,
    );
    await expect(old.readPublishedCustomEmojiId(name)).rejects.toBe(
      "unknown_connection",
    );
    expect(byName).toHaveBeenCalledTimes(2);
  } finally {
    await current.close();
  }
});

test("an older page cannot revive an earlier ID after the latest incarnation was confirmed missing", async () => {
  const otherChannel = "o".repeat(26);
  const olderPost = "x".repeat(26);
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const reads = vi
    .spyOn(PostsApi.prototype, "getPostsForChannel")
    .mockImplementationOnce(async () => {
      await held;
      return {
        order: [olderPost],
        posts: {
          [olderPost]: {
            ...post(olderPost, "", 10, [metadata(firstId, name)]),
            channelId: otherChannel,
          },
        },
      };
    })
    .mockResolvedValueOnce({
      order: [root],
      posts: { [root]: post(root, "", 20, [metadata(nextId, name, 20)]) },
    });
  vi.spyOn(EmojiApi.prototype, "getEmojiImageRaw").mockRejectedValue(
    new ResponseError(
      Response.json(
        {
          id: "app.emoji.get.no_result",
          status_code: 404,
        },
        { status: 404 },
      ),
    ),
  );
  const exact = vi
    .spyOn(EmojiApi.prototype, "getEmojiByName")
    .mockRejectedValue(
      new ResponseError(
        Response.json(
          {
            id: "app.emoji.get_by_name.no_result",
            status_code: 404,
          },
          { status: 404 },
        ),
      ),
    );
  const account = await openAccountRestConnection(origin, userId);
  try {
    const oldPage = account.refreshChannelHistory({
      ...latest(),
      channelId: otherChannel,
    });
    await vi.waitFor(() => expect(reads).toHaveBeenCalledOnce());
    await account.refreshChannelHistory(latest());
    expect(await account.readPublishedCustomEmojiId(name)).toBe(nextId);
    const reader = new AbortController();
    const emoji = { kind: "emoji", id: nextId } as const;
    await account.imageSources.acquire(emoji, reader.signal);
    reader.abort();
    expect(account.imageSources.peek(emoji)).toBeDefined();
    await expect(account.readCustomEmojiImage(nextId)).resolves.toEqual({
      kind: "missing",
    });
    expect(account.imageSources.peek(emoji)).toBeUndefined();
    expect(ipc).toHaveBeenCalledWith("revoke_image_source", {
      path: "registered",
    });

    release();
    await expect(oldPage).resolves.toMatchObject({ kind: "applied" });
    await expect(
      Promise.all(
        [name, name, name].map((token) =>
          account.readPublishedCustomEmojiId(token),
        ),
      ),
    ).resolves.toEqual([undefined, undefined, undefined]);
    await expect(
      account.readPublishedCustomEmojiId(name),
    ).resolves.toBeUndefined();
    expect(exact).toHaveBeenCalledOnce();
  } finally {
    await account.close();
  }
});

test("a new emoji in a fresh signed response can replace its ID without a post edit", async () => {
  vi.spyOn(PostsApi.prototype, "getPost")
    .mockResolvedValueOnce(post(root, "", 10, [metadata(firstId, name)]))
    .mockResolvedValueOnce(post(root, "", 10, [metadata(nextId, name, 20)]));
  const byName = vi.spyOn(EmojiApi.prototype, "getEmojiByName");
  const account = await openAccountRestConnection(origin, userId);
  try {
    await account.readPostAnchor(root);
    await expect(account.readPublishedCustomEmojiId(name)).resolves.toBe(
      firstId,
    );
    await account.readPostAnchor(root);
    await expect(account.readPublishedCustomEmojiId(name)).resolves.toBe(
      nextId,
    );
    expect(byName).not.toHaveBeenCalled();
  } finally {
    await account.close();
  }
});

test("an emoji URL miss clears a cached blob and cancels an older signed image read", async () => {
  let deliver!: (image: ReturnType<typeof imageResponse>) => void;
  const held = new Promise<ReturnType<typeof imageResponse>>((resolve) => {
    deliver = resolve;
  });
  const imageReads = vi
    .spyOn(EmojiApi.prototype, "getEmojiImageRaw")
    .mockResolvedValueOnce(imageResponse("first"))
    .mockReturnValueOnce(held)
    .mockImplementation(async () => imageResponse("new"));
  const account = await openAccountRestConnection(origin, userId);
  try {
    expect((await account.readCustomEmojiImage(firstId)).kind).toBe("found");
    const pending = account.readCustomEmojiImage(secondId);
    await vi.waitFor(() => expect(imageReads).toHaveBeenCalledTimes(2));
    for (const id of [firstId, secondId]) {
      const address = await account.imageSources.acquire(
        { kind: "emoji", id },
        account.lifetime,
      );
      expect(await address.result(account.lifetime)).toMatchObject({
        status: 404,
      });
    }
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    deliver(imageResponse("stale"));
    expect(account.borrowCustomEmojiImage(firstId)).toBeUndefined();
    await account.readCustomEmojiImage(firstId);
    await account.readCustomEmojiImage(secondId);
    expect(imageReads.mock.calls.map(([request]) => request.emojiId)).toEqual([
      firstId,
      secondId,
      firstId,
      secondId,
    ]);
  } finally {
    await account.close();
  }
});
