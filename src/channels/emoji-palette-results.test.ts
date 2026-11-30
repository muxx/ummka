import { expect, test, vi } from "vitest";
import { ResponseError } from "../../vendor/mattermost/index.js";
import {
  type EmojiCatalogAccount,
  openEmojiPaletteResults,
} from "./emoji-palette-results.ts";

type Catalog = Awaited<ReturnType<EmojiCatalogAccount["readCustomEmojiPage"]>>;
function row(index: number, name = `emoji_${index}`) {
  return {
    id: String(index).padStart(26, "0"),
    name,
    creatorId: "u".repeat(26),
    createAt: 1,
    updateAt: 1,
    deleteAt: 0,
  };
}
function response(first: number, count: number): Catalog {
  return {
    kind: "ready",
    emoji: Array.from({ length: count }, (_, i) => row(i + first)),
  };
}
function pending() {
  let resolve!: (answer: Catalog) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<Catalog>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
function account() {
  return {
    readCustomEmojiPage: vi.fn<EmojiCatalogAccount["readCustomEmojiPage"]>(),
    searchCustomEmoji: vi.fn<EmojiCatalogAccount["searchCustomEmoji"]>(),
  };
}

test("uses the raw page length, merges overlaps in place and stops on an empty terminal page", async () => {
  const api = account();
  api.readCustomEmojiPage
    .mockResolvedValueOnce(response(0, 48))
    .mockResolvedValueOnce(response(47, 48))
    .mockResolvedValueOnce(response(95, 0));
  const model = openEmojiPaletteResults(api);
  await model.readNext();
  const initial = model.getSnapshot().browse.entries;
  await model.readNext();
  const partial = model.getSnapshot().browse;
  expect(partial.entries).toHaveLength(95);
  expect(partial.entries.slice(0, 48)).toEqual(initial);
  expect(partial.entries[48].name).toBe("emoji_48");
  expect(partial.nextPage).toBe(2);
  await model.readNext();
  expect(model.getSnapshot().browse).toEqual({
    phase: "ready",
    entries: partial.entries,
    nextPage: null,
  });
  await model.readNext();
  expect(api.readCustomEmojiPage.mock.calls.map(([query]) => query)).toEqual([
    { page: 0, perPage: 48 },
    { page: 1, perPage: 48 },
    { page: 2, perPage: 48 },
  ]);
});

test("deduplicates reads and retries the failed page while keeping rows", async () => {
  const second = pending();
  const retry = pending();
  const api = account();
  api.readCustomEmojiPage
    .mockResolvedValueOnce(response(0, 48))
    .mockReturnValueOnce(second.promise)
    .mockReturnValueOnce(retry.promise);
  const model = openEmojiPaletteResults(api);
  await model.readNext();
  const entries = model.getSnapshot().browse.entries;
  const attempt = model.readNext();
  await model.readNext();
  expect(api.readCustomEmojiPage).toHaveBeenCalledTimes(2);
  expect(model.getSnapshot().browse).toEqual({
    entries,
    phase: "loading",
    nextPage: 1,
  });
  second.reject(new Error("unreachable"));
  await attempt;
  expect(model.getSnapshot().browse).toEqual({
    entries,
    phase: "failed",
    nextPage: 1,
  });
  await model.readNext();
  expect(api.readCustomEmojiPage).toHaveBeenCalledTimes(2);
  const repeating = model.readNext({ retry: true });
  await model.readNext({ retry: true });
  expect(api.readCustomEmojiPage).toHaveBeenCalledTimes(3);
  expect(api.readCustomEmojiPage.mock.calls[2]?.[0].page).toBe(1);
  retry.resolve(response(48, 1));
  await repeating;
  expect(model.getSnapshot().browse.entries).toHaveLength(49);
  expect(model.getSnapshot().browse.nextPage).toBeNull();
});

test("late pages update browse independently and late cancelled searches cannot replace results", async () => {
  const first = pending();
  const old = pending();
  const recent = pending();
  const api = account();
  api.readCustomEmojiPage.mockReturnValue(first.promise);
  api.searchCustomEmoji
    .mockReturnValueOnce(old.promise)
    .mockReturnValueOnce(recent.promise);
  const model = openEmojiPaletteResults(api);
  const page = model.readNext();
  const previous = model.search("old");
  const latest = model.search("recent");
  expect(api.searchCustomEmoji.mock.calls[0]?.[1]?.aborted).toBe(true);
  expect(api.readCustomEmojiPage.mock.calls[0]?.[1]?.aborted).toBe(false);
  first.resolve(response(0, 48));
  await page;
  recent.resolve(response(47, 1));
  await latest;
  old.resolve(response(100, 1));
  await previous;
  expect(model.getSnapshot().search).toMatchObject({
    term: "recent",
    phase: "ready",
    entries: [{ name: "emoji_47" }],
  });
  const browse = model.getSnapshot().browse;
  model.clearSearch();
  expect(model.getSnapshot().search.entries).toEqual([]);
  expect(model.getSnapshot().browse).toBe(browse);
  expect(api.readCustomEmojiPage).toHaveBeenCalledExactlyOnceWith(
    { page: 0, perPage: 48 },
    expect.any(AbortSignal),
  );
});

test("closing the picker cancels only its search, while retiring its account cancels the catalog", async () => {
  const lifetime = new AbortController();
  const old = { ...account(), lifetime: lifetime.signal };
  const next = account();
  const page = pending();
  const search = pending();
  old.readCustomEmojiPage.mockReturnValue(page.promise);
  old.searchCustomEmoji.mockReturnValue(search.promise);
  next.readCustomEmojiPage.mockResolvedValue(response(100, 1));
  const previous = openEmojiPaletteResults(old);
  const changed = vi.fn();
  previous.subscribe(changed);
  const browseRead = previous.readNext();
  const searchRead = previous.search("old");
  previous.close();
  changed.mockClear();

  expect(old.readCustomEmojiPage.mock.calls[0]?.[1]?.aborted).toBe(false);
  expect(old.searchCustomEmoji.mock.calls[0]?.[1]?.aborted).toBe(true);
  lifetime.abort();

  const replacement = openEmojiPaletteResults(next);
  await replacement.readNext();
  expect(old.readCustomEmojiPage.mock.calls[0]?.[1]?.aborted).toBe(true);
  expect(old.searchCustomEmoji.mock.calls[0]?.[1]?.aborted).toBe(true);
  expect(next.readCustomEmojiPage.mock.calls[0]?.[0].page).toBe(0);
  page.resolve(response(0, 48));
  search.resolve(response(0, 1));
  await Promise.all([browseRead, searchRead]);
  expect(changed).not.toHaveBeenCalled();
  expect(previous.getSnapshot().browse.entries).toEqual([]);
  expect(previous.getSnapshot().search.entries).toEqual([]);
  expect(replacement.getSnapshot().browse.entries).toMatchObject([
    { name: "emoji_100" },
  ]);
});

test("reopens with confirmed pages, shares the held refresh and retains the same order", async () => {
  const api = account();
  const refresh = pending();
  api.readCustomEmojiPage
    .mockResolvedValueOnce(response(0, 48))
    .mockResolvedValueOnce(response(48, 2))
    .mockReturnValueOnce(refresh.promise);
  const original = openEmojiPaletteResults(api);
  await original.refresh();
  await original.readNext();
  const confirmed = original.getSnapshot().browse;
  original.close();

  const second = openEmojiPaletteResults(api);
  expect(second.getSnapshot().browse).toBe(confirmed);
  const started = second.refresh();
  expect(second.getSnapshot().browse.entries).toBe(confirmed.entries);
  second.close();
  const third = openEmojiPaletteResults(api);
  await third.refresh();
  expect(third.getSnapshot().browse.entries).toBe(confirmed.entries);
  expect(
    api.readCustomEmojiPage.mock.calls.map(([query]) => query.page),
  ).toEqual([0, 1, 0]);

  refresh.resolve(response(0, 48));
  await started;
  expect(third.getSnapshot().browse).toEqual(confirmed);
});

test("retains results on a transient failure, then retires them and an in-flight search on refusal", async () => {
  const failingRefresh = pending();
  const retry = pending();
  const lateSearch = pending();
  const api = account();
  api.readCustomEmojiPage
    .mockResolvedValueOnce(response(0, 2))
    .mockReturnValueOnce(failingRefresh.promise)
    .mockReturnValueOnce(retry.promise);
  api.searchCustomEmoji
    .mockResolvedValueOnce(response(1, 1))
    .mockReturnValueOnce(lateSearch.promise);
  const first = openEmojiPaletteResults(api);
  await first.refresh();
  await first.search("emoji_1");
  first.close();

  const reopened = openEmojiPaletteResults(api);
  const refresh = reopened.refresh();
  const search = reopened.search("emoji_1");
  expect(reopened.getSnapshot().search).toMatchObject({
    term: "emoji_1",
    phase: "loading",
    entries: [{ name: "emoji_1" }],
  });
  failingRefresh.reject(new TypeError("lost response"));
  await refresh;
  expect(reopened.getSnapshot().browse).toMatchObject({
    phase: "failed",
    entries: [{ name: "emoji_0" }, { name: "emoji_1" }],
  });
  const repeating = reopened.readNext({ retry: true });
  retry.reject(new ResponseError(new Response(null, { status: 403 })));
  await repeating;
  lateSearch.resolve(response(1, 1));
  await search;
  expect(reopened.getSnapshot()).toEqual({
    browse: { phase: "disabled", entries: [], nextPage: null },
    search: { phase: "idle", entries: [], term: "" },
    denied: true,
  });
  expect(
    api.readCustomEmojiPage.mock.calls.map(([query]) => query.page),
  ).toEqual([0, 0, 0]);
  const other = openEmojiPaletteResults(account());
  expect(other.getSnapshot().browse.entries).toEqual([]);
  expect(other.getSnapshot().denied).toBe(false);
});
