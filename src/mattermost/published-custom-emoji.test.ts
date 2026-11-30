import { expect, test, vi } from "vitest";
import type { Emoji, Post } from "../../vendor/mattermost/index.js";
import { publishedCustomEmojiIds } from "./published-custom-emoji.ts";

const name = "aurora_night";
const renamed = "northern_light";
const id = "e".repeat(26);
const newerId = "n".repeat(26);
const creatorId = "u".repeat(26);

function emoji(overrides: Partial<Emoji> = {}): Emoji {
  return {
    id,
    name,
    creatorId,
    createAt: 10,
    updateAt: 10,
    deleteAt: 0,
    ...overrides,
  };
}

function post(emojis: Emoji[], deleteAt = 0): Post {
  return { deleteAt, metadata: { emojis } };
}

function missing() {
  return { kind: "missing" } as const;
}

function found(entry: Emoji) {
  return { kind: "found" as const, emoji: entry };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const result = new Promise<T>((finish) => {
    resolve = finish;
  });
  return { result, resolve };
}

test("uses only active, valid metadata and prefers a newer creation to a late same-name identity", async () => {
  const lifetime = new AbortController();
  const lookup = vi.fn(async () => missing());
  const published = publishedCustomEmojiIds(lookup, lifetime.signal);
  published.observePosts([
    post([emoji({ id: "bad", name: "bad_identity" })]),
    post([emoji({ name: "deleted_emoji", deleteAt: 19 })]),
    post([emoji({ name: "deleted_post" })], 19),
    post([emoji({ name: "bad_time", updateAt: 9 })]),
    post([emoji()]),
    post([emoji({ id: newerId, createAt: 20, updateAt: 20 })]),
    post([emoji({ updateAt: 50 })]),
  ]);
  expect(lookup).not.toHaveBeenCalled();
  await expect(published.read(name, lifetime.signal)).resolves.toBe(newerId);
  expect(lookup).not.toHaveBeenCalled();

  for (const uncertain of [
    "bad_identity",
    "deleted_emoji",
    "deleted_post",
    "bad_time",
  ])
    await expect(
      published.read(uncertain, lifetime.signal),
    ).resolves.toBeUndefined();
  expect(lookup).toHaveBeenCalledTimes(4);
});

test("accepts same-ID name changes only on a new revision and falls back for the retired name", async () => {
  const lifetime = new AbortController();
  const lookup = vi.fn(async () => missing());
  const published = publishedCustomEmojiIds(lookup, lifetime.signal);
  published.observePosts([post([emoji()])]);
  published.observePosts([post([emoji({ name: renamed })])]);
  await expect(published.read(name, lifetime.signal)).resolves.toBe(id);

  published.observePosts([post([emoji({ name: renamed, updateAt: 20 })])]);
  published.observePosts([post([emoji()])]);
  await expect(published.read(renamed, lifetime.signal)).resolves.toBe(id);
  expect(lookup).not.toHaveBeenCalled();
  await expect(published.read(name, lifetime.signal)).resolves.toBeUndefined();
  await expect(published.read(name, lifetime.signal)).resolves.toBeUndefined();
  expect(lookup).toHaveBeenCalledOnce();
  expect(lookup).toHaveBeenCalledWith(name, expect.any(AbortSignal));
});

test.each([found(emoji()), missing()])(
  "a held lookup returning $kind cannot overwrite a confirmed mapping",
  async (old) => {
    const lifetime = new AbortController();
    const stale = deferred<typeof old>();
    const lookup = vi.fn(() => stale.result);
    const published = publishedCustomEmojiIds(lookup, lifetime.signal);
    const first = published.read(name, lifetime.signal);
    const second = published.read(name, lifetime.signal);
    expect(lookup).toHaveBeenCalledOnce();

    published.observePosts([
      post([emoji({ id: newerId, createAt: 20, updateAt: 20 })]),
    ]);
    await expect(published.read(name, lifetime.signal)).resolves.toBe(newerId);
    stale.resolve(old);
    await expect(first).resolves.toBe(newerId);
    await expect(second).resolves.toBe(newerId);
    expect(lookup).toHaveBeenCalledOnce();
  },
);

test("deletion invalidates the learned ID, ignores a late copy and allows a new incarnation", async () => {
  const lifetime = new AbortController();
  const lookup = vi.fn(async () =>
    found(emoji({ id: newerId, createAt: 20, updateAt: 20 })),
  );
  const published = publishedCustomEmojiIds(lookup, lifetime.signal);
  const old = post([emoji()]);
  published.observePosts([old]);
  published.missingImage(id);
  published.observePosts([old]);
  await expect(published.read(name, lifetime.signal)).resolves.toBe(newerId);
  expect(lookup).toHaveBeenCalledOnce();

  published.missingImage(id);
  published.observePosts([old]);
  await expect(published.read(name, lifetime.signal)).resolves.toBe(newerId);
  expect(lookup).toHaveBeenCalledOnce();
});

test("an authoritative miss is shared and a new observation replaces it", async () => {
  const lifetime = new AbortController();
  const lookup = vi.fn(async () => missing());
  const published = publishedCustomEmojiIds(lookup, lifetime.signal);
  await expect(
    Promise.all([
      published.read(name, lifetime.signal),
      published.read(name, lifetime.signal),
    ]),
  ).resolves.toEqual([undefined, undefined]);
  await expect(published.read(name, lifetime.signal)).resolves.toBeUndefined();
  expect(lookup).toHaveBeenCalledOnce();
  published.observePosts([post([emoji()])]);
  await expect(published.read(name, lifetime.signal)).resolves.toBe(id);
  expect(lookup).toHaveBeenCalledOnce();
});

test("a transport refusal is retryable and never becomes a missing name", async () => {
  const lifetime = new AbortController();
  const error = new Error("No connection");
  const lookup = vi
    .fn<(_: string, signal: AbortSignal) => Promise<ReturnType<typeof found>>>()
    .mockRejectedValueOnce(error)
    .mockResolvedValueOnce(found(emoji()));
  const published = publishedCustomEmojiIds(lookup, lifetime.signal);
  await expect(published.read(name, lifetime.signal)).rejects.toBe(error);
  await expect(published.read(name, lifetime.signal)).resolves.toBe(id);
  expect(lookup).toHaveBeenCalledTimes(2);
});

test("cancellation releases one reader at a time and cancelled results cannot populate a new attempt", async () => {
  const lifetime = new AbortController();
  const first = new AbortController();
  const second = new AbortController();
  const third = new AbortController();
  const old = deferred<ReturnType<typeof found>>();
  const lookup = vi
    .fn<
      (name: string, signal: AbortSignal) => Promise<ReturnType<typeof found>>
    >()
    .mockReturnValueOnce(old.result)
    .mockResolvedValueOnce(found(emoji({ id: newerId })));
  const published = publishedCustomEmojiIds(lookup, lifetime.signal);
  const one = published.read(name, first.signal);
  const two = published.read(name, second.signal);
  const owner = lookup.mock.calls[0][1];
  const reason = new Error("Reader left");
  first.abort(reason);
  await expect(one).rejects.toBe(reason);
  expect(owner.aborted).toBe(false);
  second.abort(reason);
  await expect(two).rejects.toBe(reason);
  expect(owner.reason).toBe(reason);
  await expect(published.read(name, third.signal)).resolves.toBe(newerId);
  old.resolve(found(emoji()));
  await old.result;
  await expect(published.read(name, third.signal)).resolves.toBe(newerId);
  expect(lookup).toHaveBeenCalledTimes(2);
});

test("keeps the identity index bounded and leaves unrequested rows silent", async () => {
  const lifetime = new AbortController();
  const lookup = vi.fn(async () => missing());
  const published = publishedCustomEmojiIds(lookup, lifetime.signal);
  const rows = Array.from({ length: 257 }, (_, i) =>
    emoji({ id: i.toString().padStart(26, "0"), name: `fixture_${i}` }),
  );
  published.observePosts([post(rows)]);
  await expect(published.read("fixture_256", lifetime.signal)).resolves.toBe(
    rows[256].id,
  );
  expect(lookup).not.toHaveBeenCalled();
  await expect(
    published.read("fixture_0", lifetime.signal),
  ).resolves.toBeUndefined();
  expect(lookup).toHaveBeenCalledOnce();
});
