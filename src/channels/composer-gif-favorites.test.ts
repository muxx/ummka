import { expect, test, vi } from "vitest";
import { composerGifFavorites } from "./composer-gif-favorites.ts";

function account(initial: string[]) {
  let ids = [...initial];
  return {
    readGifFavorites: vi.fn(async () => [...ids]),
    addGifFavorite: vi.fn(async (id: string) => {
      if (!ids.includes(id)) ids.unshift(id);
    }),
    removeGifFavorite: vi.fn(async (id: string) => {
      ids = ids.filter((known) => known !== id);
    }),
  };
}

test("one store per account reads the saved list after this window's writes", async () => {
  const source = account(["b", "a"]);
  const favorites = composerGifFavorites(source);
  expect(composerGifFavorites(source)).toBe(favorites);
  expect(composerGifFavorites(account([]))).not.toBe(favorites);
  expect(favorites.getSnapshot()).toEqual({ ids: [], status: "loading" });
  const starring = favorites.toggle("c", true);
  expect(favorites.getSnapshot().ids).toEqual(["c"]);
  await favorites.refresh();
  await starring;
  expect(source.addGifFavorite).toHaveBeenCalledBefore(source.readGifFavorites);
  expect(favorites.getSnapshot()).toEqual({
    ids: ["c", "b", "a"],
    status: "ready",
  });
});

test("a refused change removes only itself and keeps the confirmed writes", async () => {
  const source = account(["a"]);
  const favorites = composerGifFavorites(source);
  await favorites.refresh();
  const listener = vi.fn();
  favorites.subscribe(listener);
  source.removeGifFavorite.mockRejectedValueOnce("history_unavailable");
  const added = favorites.toggle("b", true);
  // A newer change of the same GIF replaces the pending one.
  const removed = favorites.toggle("b", false);
  const other = favorites.toggle("a", false);
  expect(favorites.getSnapshot().ids).toEqual([]);
  await added;
  await expect(removed).rejects.toBe("history_unavailable");
  await other;
  // "b" was saved by the first write; the refused removal leaves it starred.
  expect(favorites.getSnapshot().ids).toEqual(["b"]);
  expect(listener).toHaveBeenCalled();
});

test("a read held past a star or unstar cannot replace the confirmed result", async () => {
  for (const starred of [true, false]) {
    const source = account(["a"]);
    const favorites = composerGifFavorites(source);
    await favorites.refresh();
    // The next read returns the list as it was before the change.
    let release!: () => void;
    source.readGifFavorites.mockImplementationOnce(
      () =>
        new Promise<string[]>((resolve) => {
          release = () => resolve(["a"]);
        }),
    );
    const refreshing = favorites.refresh();
    await Promise.resolve();
    expect(source.readGifFavorites).toHaveBeenCalledTimes(2);
    const change = starred
      ? favorites.toggle("b", true)
      : favorites.toggle("a", false);
    expect(favorites.getSnapshot().ids).toEqual(starred ? ["b", "a"] : []);
    // Give the write every chance to finish before the held read returns.
    await new Promise((resolve) => setTimeout(resolve, 0));
    release();
    await refreshing;
    await change;
    expect(favorites.getSnapshot()).toEqual({
      ids: starred ? ["b", "a"] : [],
      status: "ready",
    });
    await favorites.refresh();
    expect(favorites.getSnapshot().ids).toEqual(starred ? ["b", "a"] : []);
  }
});

test("a failed first read can be retried; a later failure keeps the list", async () => {
  const source = account(["a"]);
  source.readGifFavorites.mockRejectedValueOnce("history_unavailable");
  const favorites = composerGifFavorites(source);
  await favorites.refresh();
  expect(favorites.getSnapshot()).toEqual({ ids: [], status: "failed" });
  await favorites.refresh();
  expect(favorites.getSnapshot()).toEqual({ ids: ["a"], status: "ready" });
  source.readGifFavorites.mockRejectedValueOnce("history_unavailable");
  await favorites.refresh();
  expect(favorites.getSnapshot()).toEqual({ ids: ["a"], status: "ready" });
});
