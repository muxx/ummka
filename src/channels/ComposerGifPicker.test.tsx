import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  type GifPage,
  type GifResult,
  readGifPage,
  readGifPreview,
  readGifsById,
} from "../mattermost/giphy.ts";
import { ComposerGifPicker } from "./ComposerGifPicker.tsx";
import "./workspace-dom.test-utils.ts";

vi.mock("../mattermost/giphy.ts", async (original) => ({
  // The pure link parser stays real; host reads are mocked.
  ...(await original<typeof import("../mattermost/giphy.ts")>()),
  readGifPage: vi.fn(),
  readGifPreview: vi.fn(),
  readGifsById: vi.fn(),
}));
const pages = vi.mocked(readGifPage);
const previews = vi.mocked(readGifPreview);
const byId = vi.mocked(readGifsById);

/** A local favorites table, most recent first, like the host's. */
function favoritesAccount(initial: string[] = []) {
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

function gif(id: string, title = `Title ${id}`, height = 150): GifResult {
  return {
    id,
    title,
    url: `https://media.giphy.com/media/${id}/200.gif`,
    preview: {
      url: `https://media.giphy.com/media/${id}/200w.gif`,
      width: 200,
      height,
      still: `https://media.giphy.com/media/${id}/200w_s.gif`,
    },
  };
}

function page(ids: string[], nextOffset: number | null = null): GifPage {
  return { results: ids.map((id) => gif(id)), nextOffset };
}

let created: string[];
let revoked: string[];
beforeEach(() => {
  created = [];
  revoked = [];
  pages.mockReset();
  previews.mockReset();
  byId.mockReset();
  byId.mockImplementation(async (_key, ids) => ids.map((id) => gif(id)));
  previews.mockImplementation(async (url) => new Blob([url]));
  URL.createObjectURL = vi.fn((blob: Blob) => {
    const url = `blob:fixture/${created.length}`;
    created.push(url);
    void blob;
    return url;
  });
  URL.revokeObjectURL = vi.fn((url: string) => {
    revoked.push(url);
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function show(props: Partial<Parameters<typeof ComposerGifPicker>[0]> = {}) {
  const anchor = document.createElement("button");
  document.body.append(anchor);
  const close = vi.fn<(markdown?: string) => boolean>(() => true);
  const account = props.account ?? favoritesAccount();
  const view = render(
    <ComposerGifPicker
      gifKey="key"
      account={account}
      anchor={anchor}
      keyboard
      language="en"
      online
      close={close}
      {...props}
    />,
  );
  const dialog = () =>
    within(screen.getByRole("dialog", { name: "Insert GIF" }));
  return { anchor, close, view, dialog, account };
}

test("shows trending GIFs, then searches the typed filter after a pause", async () => {
  pages
    .mockResolvedValueOnce(page(["a", "b"]))
    .mockResolvedValueOnce(page(["c"]));
  const { dialog } = show();
  const search = dialog().getByRole("searchbox", { name: "Search for GIFs" });
  expect(search.getAttribute("placeholder")).toBe("Search GIPHY");
  expect(document.activeElement).toBe(search);
  dialog().getByText("Powered by GIPHY");
  await dialog().findByRole("button", { name: "Title a" });
  expect(pages).toHaveBeenCalledWith("key", "", 0, expect.any(AbortSignal));

  // Only one leading and one trailing colon are removed. "@" stays for GIPHY.
  fireEvent.change(search, { target: { value: ":@giphy cat::" } });
  expect(pages).toHaveBeenCalledTimes(1);
  await dialog().findByRole("button", { name: "Title c" });
  expect(pages).toHaveBeenLastCalledWith(
    "key",
    "@giphy cat:",
    0,
    expect.any(AbortSignal),
  );
  expect(dialog().queryByRole("button", { name: "Title a" })).toBeNull();
  // Each tile reserves its preview's proportions before the image arrives.
  const tile = dialog().getByRole("button", { name: "Title c" });
  expect(tile.style.aspectRatio).toBe("200 / 150");
  await waitFor(() =>
    expect(tile.querySelector("img")?.getAttribute("src")).toMatch(/^blob:/),
  );
  expect(previews).toHaveBeenCalledWith(
    "https://media.giphy.com/media/c/200w.gif",
    expect.any(AbortSignal),
  );
});

test("waits for IME composition before searching", async () => {
  pages.mockResolvedValue(page(["a"]));
  const { dialog } = show();
  await dialog().findByRole("button", { name: "Title a" });
  const search = dialog().getByRole("searchbox");
  fireEvent.compositionStart(search);
  fireEvent.change(search, { target: { value: "ねこ" } });
  await new Promise((resolve) => setTimeout(resolve, 400));
  expect(pages).toHaveBeenCalledTimes(1);
  fireEvent.keyDown(search, { key: "Escape", isComposing: true });
  expect(screen.queryByRole("dialog")).toBeTruthy();
  fireEvent.compositionEnd(search, { target: { value: "ねこ" } });
  await waitFor(() =>
    expect(pages).toHaveBeenLastCalledWith(
      "key",
      "ねこ",
      0,
      expect.any(AbortSignal),
    ),
  );
});

test("inserts the official Markdown with an escaped title and the chosen URL", async () => {
  pages.mockResolvedValue({
    results: [gif("a", "Cats [are] \\ great\nGIF")],
    nextOffset: null,
  });
  const { dialog, close } = show();
  fireEvent.click(
    await dialog().findByRole("button", { name: "Cats [are] \\ great\nGIF" }),
  );
  expect(close).toHaveBeenCalledWith(
    "![Cats \\[are\\] \\\\ great GIF](https://media.giphy.com/media/a/200.gif)",
  );
});

test("an untitled GIF keeps an accessible name and an empty alt text", async () => {
  pages.mockResolvedValue({ results: [gif("a", "")], nextOffset: null });
  const { dialog, close } = show();
  fireEvent.click(await dialog().findByRole("button", { name: "GIF" }));
  expect(close).toHaveBeenCalledWith(
    "![](https://media.giphy.com/media/a/200.gif)",
  );
});

test("Escape closes without inserting", async () => {
  pages.mockResolvedValue(page(["a"]));
  const { dialog, close } = show();
  await dialog().findByRole("button", { name: "Title a" });
  fireEvent.keyDown(dialog().getByRole("searchbox"), { key: "Escape" });
  expect(close).toHaveBeenCalledWith();
});

test("loads the next page near the end, skips repeated GIFs and stops at the last page", async () => {
  pages
    .mockResolvedValueOnce(page(["a", "b"], 10))
    .mockResolvedValueOnce(page(["b", "c"], 20))
    .mockResolvedValueOnce(page(["c"], 30));
  const { dialog } = show();
  await dialog().findByRole("button", { name: "Title b" });
  const scroll = dialog()
    .getByRole("group", { name: "GIFs" })
    .closest<HTMLElement>(".composer-gif-picker__scroll");
  if (!scroll) throw Error("Missing GIF scroll area");
  Object.defineProperties(scroll, {
    clientHeight: { configurable: true, value: 300 },
    scrollHeight: { configurable: true, value: 1000 },
  });
  scroll.scrollTop = 100;
  fireEvent.scroll(scroll);
  expect(pages).toHaveBeenCalledTimes(1);
  scroll.scrollTop = 600;
  fireEvent.scroll(scroll);
  await dialog().findByRole("button", { name: "Title c" });
  expect(pages).toHaveBeenNthCalledWith(
    2,
    "key",
    "",
    10,
    expect.any(AbortSignal),
  );
  expect(dialog().getAllByRole("button", { name: "Title b" })).toHaveLength(1);
  // The third page repeats only known GIFs. Like the GIPHY grid, it ends the list.
  await waitFor(() => expect(pages).toHaveBeenCalledTimes(3));
  fireEvent.scroll(scroll);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(pages).toHaveBeenCalledTimes(3);
  expect(dialog().getAllByRole("button", { name: /^Title / })).toHaveLength(3);
});

test("a failed next page keeps the results and retries from its offset", async () => {
  pages
    .mockResolvedValueOnce(page(["a"], 10))
    .mockRejectedValueOnce("network")
    .mockResolvedValueOnce(page(["b"]));
  const { dialog } = show();
  await dialog().findByRole("button", { name: "Title a" });
  const scroll = dialog()
    .getByRole("group", { name: "GIFs" })
    .closest<HTMLElement>(".composer-gif-picker__scroll");
  if (!scroll) throw Error("Missing GIF scroll area");
  Object.defineProperties(scroll, {
    clientHeight: { configurable: true, value: 300 },
    scrollHeight: { configurable: true, value: 300 },
  });
  fireEvent.scroll(scroll);
  await dialog().findByText("Couldn’t load more GIFs.");
  dialog().getByRole("button", { name: "Title a" });
  fireEvent.click(dialog().getByRole("button", { name: "Retry" }));
  await dialog().findByRole("button", { name: "Title b" });
  expect(pages).toHaveBeenLastCalledWith(
    "key",
    "",
    10,
    expect.any(AbortSignal),
  );
});

test("shows first loading, a failure with Retry and a confirmed empty search", async () => {
  let fail!: (reason: unknown) => void;
  pages
    .mockReturnValueOnce(
      new Promise((_, reject) => {
        fail = reject;
      }),
    )
    .mockResolvedValueOnce(page([]))
    .mockResolvedValueOnce(page([]));
  const { dialog } = show();
  dialog().getByText("Loading GIFs…");
  await act(async () => fail("refused"));
  const failure = await dialog().findByRole("alert");
  within(failure).getByText("Couldn’t load GIFs");
  fireEvent.click(within(failure).getByRole("button", { name: "Retry" }));
  expect(pages).toHaveBeenCalledTimes(2);
  await dialog().findByText("No GIFs found");
  fireEvent.change(dialog().getByRole("searchbox"), {
    target: { value: "zzzz" },
  });
  await dialog().findByText("Nothing matches “zzzz”. Try another word.");
});

test("waits offline and loads when the connection returns", async () => {
  pages.mockResolvedValue(page(["a"]));
  const { dialog, view, anchor, close, account } = show({ online: false });
  dialog().getByText("GIFs can’t load offline");
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(pages).not.toHaveBeenCalled();
  view.rerender(
    <ComposerGifPicker
      gifKey="key"
      account={account}
      anchor={anchor}
      keyboard
      language="en"
      online
      close={close}
    />,
  );
  await dialog().findByRole("button", { name: "Title a" });
});

test("arrow keys move between GIFs and Enter chooses one", async () => {
  pages.mockResolvedValue({
    results: [gif("a", "A", 100), gif("b", "B", 300), gif("c", "C", 100)],
    nextOffset: null,
  });
  const { dialog, close } = show();
  const a = await dialog().findByRole("button", { name: "A" });
  const b = dialog().getByRole("button", { name: "B" });
  const c = dialog().getByRole("button", { name: "C" });
  // Two columns: A and C on the left, B on the right. One tab stop.
  expect([a, b, c].map((tile) => tile.tabIndex)).toEqual([0, -1, -1]);
  fireEvent.keyDown(dialog().getByRole("searchbox"), { key: "ArrowDown" });
  expect(document.activeElement).toBe(a);
  fireEvent.keyDown(a, { key: "ArrowDown" });
  expect(document.activeElement).toBe(c);
  fireEvent.keyDown(c, { key: "ArrowRight" });
  expect(document.activeElement).toBe(b);
  expect(b.tabIndex).toBe(0);
  fireEvent.keyDown(b, { key: "Home" });
  expect(document.activeElement).toBe(a);
  fireEvent.keyDown(a, { key: "End" });
  expect(document.activeElement).toBe(c);
  // A native button activates on Enter.
  fireEvent.click(c);
  expect(close).toHaveBeenCalledWith(
    "![C](https://media.giphy.com/media/c/200.gif)",
  );
});

test("reduced motion shows still previews and closing revokes blob URLs", async () => {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: query === "(prefers-reduced-motion: reduce)",
      addEventListener() {},
      removeEventListener() {},
    })),
  );
  pages.mockResolvedValue(page(["a"]));
  const { dialog, view } = show();
  const tile = await dialog().findByRole("button", { name: "Title a" });
  await waitFor(() => expect(tile.querySelector("img")).toBeTruthy());
  expect(previews).toHaveBeenCalledWith(
    "https://media.giphy.com/media/a/200w_s.gif",
    expect.any(AbortSignal),
  );
  view.unmount();
  expect(revoked).toEqual(created);
  expect(created).toHaveLength(1);
});

test("Russian labels", async () => {
  pages.mockResolvedValue(page([]));
  render(
    <ComposerGifPicker
      gifKey="key"
      account={favoritesAccount()}
      anchor={document.createElement("button")}
      keyboard
      language="ru"
      online
      close={() => true}
    />,
  );
  const dialog = within(screen.getByRole("dialog", { name: "Вставить GIF" }));
  dialog.getByRole("searchbox", { name: "Поиск GIF" });
  await dialog.findByText("GIF не найдены");
  dialog.getByRole("tablist", { name: "Источник GIF" });
  dialog.getByRole("tab", { name: "GIPHY", selected: true });
  fireEvent.click(dialog.getByRole("tab", { name: "Избранное" }));
  await dialog.findByText("В избранном пока пусто");
  dialog.getByText("Здесь появятся GIF, отмеченные звёздочкой.");
});

test("Russian star labels and favorite states", async () => {
  pages.mockResolvedValue(page(["a"]));
  let fail!: (reason: unknown) => void;
  byId.mockReturnValueOnce(
    new Promise((_, reject) => {
      fail = reject;
    }),
  );
  show({ language: "ru", account: favoritesAccount(["b"]) });
  const dialog = () =>
    within(screen.getByRole("dialog", { name: "Вставить GIF" }));
  const star = await within(
    dialog().getByRole("tabpanel", { name: "GIPHY" }),
  ).findByRole("button", { name: "Добавить в избранное" });
  expect(star.getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(star);
  expect(star.getAttribute("aria-label")).toBe("Убрать из избранного");
  fireEvent.click(dialog().getByRole("tab", { name: "Избранное" }));
  await dialog().findByText("Загружаем избранное…");
  await act(async () => fail("network"));
  within(await dialog().findByRole("alert")).getByText(
    "Не загрузилось избранное",
  );
});

function panel(dialog: () => ReturnType<typeof within>, name: string) {
  return within(dialog().getByRole("tabpanel", { name }));
}

function titles(scope: ReturnType<typeof within>) {
  return scope
    .getAllByRole("button", { name: /^Title / })
    .map((tile: HTMLElement) => tile.getAttribute("aria-label"));
}

/**
 * Equal previews fill the two columns alternately. Each column is one DOM
 * subtree, so the document lists the left column, then the right one.
 */
function columnOrder(ids: string[]) {
  return [
    ...ids.filter((_, index) => index % 2 === 0),
    ...ids.filter((_, index) => index % 2 === 1),
  ].map((id) => `Title ${id}`);
}

function starOf(scope: ReturnType<typeof within>, name: string) {
  const star = scope.getByRole("button", { name }).nextElementSibling;
  if (!(star instanceof HTMLButtonElement)) throw Error(`No star for ${name}`);
  return star;
}

test("two tabs: GIPHY is selected first and arrows move between them", async () => {
  pages.mockResolvedValue(page(["a"]));
  const { dialog } = show({ account: favoritesAccount(["f"]) });
  const tablist = dialog().getByRole("tablist", { name: "GIF source" });
  const [giphy, favorites] = within(tablist).getAllByRole("tab");
  expect(giphy.textContent).toBe("GIPHY");
  expect(favorites.textContent).toBe("Favorites");
  expect(giphy.getAttribute("aria-selected")).toBe("true");
  expect([giphy.tabIndex, favorites.tabIndex]).toEqual([0, -1]);
  await panel(dialog, "GIPHY").findByRole("button", { name: "Title a" });
  expect(dialog().queryByRole("tabpanel", { name: "Favorites" })).toBeNull();
  fireEvent.keyDown(giphy, { key: "ArrowRight" });
  expect(favorites.getAttribute("aria-selected")).toBe("true");
  expect(document.activeElement).toBe(favorites);
  // Search applies only to GIPHY.
  expect(dialog().queryByRole("searchbox")).toBeNull();
  await panel(dialog, "Favorites").findByRole("button", { name: "Title f" });
  expect(dialog().queryByRole("tabpanel", { name: "GIPHY" })).toBeNull();
  fireEvent.keyDown(favorites, { key: "ArrowLeft" });
  expect(giphy.getAttribute("aria-selected")).toBe("true");
  expect(document.activeElement).toBe(giphy);
  dialog().getByRole("searchbox", { name: "Search for GIFs" });
  fireEvent.keyDown(giphy, { key: "End" });
  expect(document.activeElement).toBe(favorites);
  fireEvent.keyDown(favorites, { key: "Home" });
  expect(document.activeElement).toBe(giphy);
  // Returning keeps the results already shown.
  expect(pages).toHaveBeenCalledTimes(1);
  expect(byId).toHaveBeenCalledTimes(1);
});

test("a star changes at once, saves the ID and keeps the GIF button separate", async () => {
  pages.mockResolvedValue(page(["a", "b"]));
  const account = favoritesAccount(["b"]);
  const { dialog } = show({ account });
  const giphy = panel(dialog, "GIPHY");
  await giphy.findByRole("button", { name: "Title a" });
  const first = starOf(giphy, "Title a");
  const second = starOf(giphy, "Title b");
  await waitFor(() => expect(second.getAttribute("aria-pressed")).toBe("true"));
  expect(second.getAttribute("aria-label")).toBe("Remove from favorites");
  expect(first.getAttribute("aria-pressed")).toBe("false");
  expect(first.getAttribute("aria-label")).toBe("Add to favorites");
  expect(first.getAttribute("data-tooltip")).toBe("Add to favorites");
  // Sibling controls, not a button inside a button.
  expect(first.closest(".composer-gif-picker__tile")).toBeNull();
  fireEvent.click(first);
  expect(first.getAttribute("aria-pressed")).toBe("true");
  expect(first.getAttribute("aria-label")).toBe("Remove from favorites");
  await waitFor(() =>
    expect(account.addGifFavorite).toHaveBeenCalledExactlyOnceWith("a"),
  );
  fireEvent.click(second);
  expect(second.getAttribute("aria-pressed")).toBe("false");
  await waitFor(() =>
    expect(account.removeGifFavorite).toHaveBeenCalledExactlyOnceWith("b"),
  );
  expect(dialog().getByRole("status", { name: "" }).textContent).toBe("");
});

test("a refused star returns to its previous state and says why", async () => {
  pages.mockResolvedValue(page(["a", "b"]));
  const account = favoritesAccount(["b"]);
  account.addGifFavorite.mockRejectedValueOnce("gif_favorite_limit");
  account.removeGifFavorite.mockRejectedValueOnce("history_unavailable");
  const { dialog } = show({ account });
  const giphy = panel(dialog, "GIPHY");
  await giphy.findByRole("button", { name: "Title a" });
  const first = starOf(giphy, "Title a");
  const second = starOf(giphy, "Title b");
  await waitFor(() => expect(second.getAttribute("aria-pressed")).toBe("true"));
  fireEvent.click(first);
  expect(first.getAttribute("aria-pressed")).toBe("true");
  await dialog().findByText(
    "You can keep up to 200 favorite GIFs. Remove one to add another.",
  );
  expect(first.getAttribute("aria-pressed")).toBe("false");
  // Only the refused change is undone.
  expect(second.getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(second);
  expect(second.getAttribute("aria-pressed")).toBe("false");
  await dialog().findByText("Couldn’t update favorites.");
  expect(second.getAttribute("aria-pressed")).toBe("true");
  expect(
    dialog().getByText("Couldn’t update favorites.").getAttribute("role"),
  ).toBe("status");
});

test("Tab reaches the current GIF's star and arrows move between stars", async () => {
  pages.mockResolvedValue({
    results: [gif("a", "A", 100), gif("b", "B", 300), gif("c", "C", 100)],
    nextOffset: null,
  });
  const { dialog } = show();
  await dialog().findByRole("button", { name: "A" });
  // Each star directly follows its GIF in the tab order.
  const [a, b, c] = ["A", "B", "C"].map((name) => starOf(dialog(), name));
  expect([a, b, c].map((star) => star.tabIndex)).toEqual([0, -1, -1]);
  a.focus();
  fireEvent.keyDown(a, { key: "ArrowDown" });
  expect(document.activeElement).toBe(c);
  fireEvent.keyDown(c, { key: "ArrowRight" });
  expect(document.activeElement).toBe(b);
  expect(dialog().getByRole("button", { name: "B" }).tabIndex).toBe(0);
});

test("the Favorites tab shows a confirmed empty list without a connection", async () => {
  pages.mockResolvedValue(page(["a"]));
  const { dialog } = show({ online: false });
  fireEvent.click(dialog().getByRole("tab", { name: "Favorites" }));
  const empty = await panel(dialog, "Favorites").findByText(
    "No favorite GIFs yet",
  );
  expect(empty.closest("[role=status]")).toBeTruthy();
  panel(dialog, "Favorites").getByText("GIFs you star will appear here.");
  expect(byId).not.toHaveBeenCalled();
});

test("favorites load, fail with Retry and wait offline", async () => {
  pages.mockResolvedValue(page([]));
  let fail!: (reason: unknown) => void;
  byId.mockReturnValueOnce(
    new Promise((_, reject) => {
      fail = reject;
    }),
  );
  const account = favoritesAccount(["f", "g"]);
  const { dialog, view, anchor, close } = show({ account });
  fireEvent.click(dialog().getByRole("tab", { name: "Favorites" }));
  await panel(dialog, "Favorites").findByText("Loading favorites…");
  await act(async () => fail("refused"));
  const failure = await panel(dialog, "Favorites").findByRole("alert");
  within(failure).getByText("Couldn’t load favorites");
  view.rerender(
    <ComposerGifPicker
      gifKey="key"
      account={account}
      anchor={anchor}
      keyboard
      language="en"
      online={false}
      close={close}
    />,
  );
  await panel(dialog, "Favorites").findByText("GIFs can’t load offline");
  view.rerender(
    <ComposerGifPicker
      gifKey="key"
      account={account}
      anchor={anchor}
      keyboard
      language="en"
      online
      close={close}
    />,
  );
  // The failure keeps its Retry when the connection returns.
  fireEvent.click(
    within(await panel(dialog, "Favorites").findByRole("alert")).getByRole(
      "button",
      { name: "Retry" },
    ),
  );
  await panel(dialog, "Favorites").findByRole("button", { name: "Title f" });
  expect(byId).toHaveBeenLastCalledWith(
    "key",
    ["f", "g"],
    expect.any(AbortSignal),
  );
});

test("a local read failure offers Retry for the favorites list", async () => {
  pages.mockResolvedValue(page([]));
  const account = favoritesAccount(["f"]);
  account.readGifFavorites.mockRejectedValueOnce("history_unavailable");
  const { dialog } = show({ account });
  fireEvent.click(dialog().getByRole("tab", { name: "Favorites" }));
  const failure = await panel(dialog, "Favorites").findByRole("alert");
  within(failure).getByText("Couldn’t load favorites");
  fireEvent.click(within(failure).getByRole("button", { name: "Retry" }));
  await panel(dialog, "Favorites").findByRole("button", { name: "Title f" });
});

test("favorites keep their starred order across slices and omit removed GIFs", async () => {
  pages.mockResolvedValue(page([]));
  const ids = Array.from({ length: 25 }, (_, n) => `f${n}`);
  const account = favoritesAccount(ids);
  // GIPHY answers in its own order and no longer has f3.
  byId.mockImplementation(async (_key, wanted) =>
    [...wanted]
      .reverse()
      .filter((id) => id !== "f3")
      .map((id) => gif(id)),
  );
  const { dialog } = show({ account });
  fireEvent.click(dialog().getByRole("tab", { name: "Favorites" }));
  const favorites = panel(dialog, "Favorites");
  await favorites.findByRole("button", { name: "Title f0" });
  expect(byId).toHaveBeenCalledExactlyOnceWith(
    "key",
    ids.slice(0, 20),
    expect.any(AbortSignal),
  );
  expect(titles(favorites)).toEqual(
    columnOrder(ids.slice(0, 20).filter((id) => id !== "f3")),
  );
  const scroll = dialog().getByRole("tabpanel", { name: "Favorites" });
  Object.defineProperties(scroll, {
    clientHeight: { configurable: true, value: 300 },
    scrollHeight: { configurable: true, value: 1000 },
  });
  scroll.scrollTop = 600;
  fireEvent.scroll(scroll);
  await favorites.findByRole("button", { name: "Title f24" });
  expect(byId).toHaveBeenLastCalledWith(
    "key",
    ids.slice(20),
    expect.any(AbortSignal),
  );
  expect(titles(favorites)).toEqual(
    columnOrder(ids.filter((id) => id !== "f3")),
  );
  // A removed GIF stays starred on the device.
  expect(account.removeGifFavorite).not.toHaveBeenCalled();
  fireEvent.scroll(scroll);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(byId).toHaveBeenCalledTimes(2);
});

test("slices without any remaining GIF continue instead of showing an empty tab", async () => {
  pages.mockResolvedValue(page([]));
  const ids = Array.from({ length: 21 }, (_, n) => `f${n}`);
  byId.mockImplementation(async (_key, wanted) =>
    wanted.filter((id) => id === "f20").map((id) => gif(id)),
  );
  const { dialog } = show({ account: favoritesAccount(ids) });
  fireEvent.click(dialog().getByRole("tab", { name: "Favorites" }));
  await panel(dialog, "Favorites").findByRole("button", { name: "Title f20" });
  expect(byId).toHaveBeenCalledTimes(2);
});

test("unstarring a favorite removes only that GIF and focuses its neighbor", async () => {
  pages.mockResolvedValue(page(["x"]));
  const account = favoritesAccount(["f1", "f2", "f3"]);
  const { dialog, close } = show({ account });
  fireEvent.click(dialog().getByRole("tab", { name: "Favorites" }));
  const favorites = panel(dialog, "Favorites");
  await favorites.findByRole("button", { name: "Title f3" });
  const scroll = dialog().getByRole("tabpanel", { name: "Favorites" });
  scroll.scrollTop = 40;
  const star = starOf(favorites, "Title f2");
  star.focus();
  fireEvent.click(star);
  expect(titles(favorites)).toEqual(columnOrder(["f1", "f3"]));
  expect(document.activeElement).toBe(
    favorites.getByRole("button", { name: "Title f3" }),
  );
  expect(scroll.scrollTop).toBe(40);
  await waitFor(() =>
    expect(account.removeGifFavorite).toHaveBeenCalledExactlyOnceWith("f2"),
  );
  expect(byId).toHaveBeenCalledTimes(1);
  // The last GIF hands focus to its predecessor.
  fireEvent.click(starOf(favorites, "Title f3"));
  expect(document.activeElement).toBe(
    favorites.getByRole("button", { name: "Title f1" }),
  );
  // Choosing a favorite inserts the same Markdown as a search result.
  fireEvent.click(favorites.getByRole("button", { name: "Title f1" }));
  expect(close).toHaveBeenCalledWith(
    "![Title f1](https://media.giphy.com/media/f1/200.gif)",
  );
});

test("removing the last favorite shows the empty state and focuses the tab", async () => {
  pages.mockResolvedValue(page([]));
  const { dialog } = show({ account: favoritesAccount(["f1"]) });
  const tab = dialog().getByRole("tab", { name: "Favorites" });
  fireEvent.click(tab);
  const favorites = panel(dialog, "Favorites");
  await favorites.findByRole("button", { name: "Title f1" });
  fireEvent.click(
    favorites.getByRole("button", { name: "Remove from favorites" }),
  );
  await favorites.findByText("No favorite GIFs yet");
  expect(document.activeElement).toBe(tab);
});

test("a refused unstar brings the favorite back in place", async () => {
  pages.mockResolvedValue(page([]));
  const account = favoritesAccount(["f1", "f2"]);
  account.removeGifFavorite.mockRejectedValueOnce("history_unavailable");
  const { dialog } = show({ account });
  fireEvent.click(dialog().getByRole("tab", { name: "Favorites" }));
  const favorites = panel(dialog, "Favorites");
  await favorites.findByRole("button", { name: "Title f2" });
  fireEvent.click(starOf(favorites, "Title f1"));
  expect(titles(favorites)).toEqual(["Title f2"]);
  await dialog().findByText("Couldn’t update favorites.");
  expect(titles(favorites)).toEqual(columnOrder(["f1", "f2"]));
  expect(byId).toHaveBeenCalledTimes(1);
});

test("a GIF starred on the GIPHY tab appears first among favorites", async () => {
  pages.mockResolvedValue(page(["a"]));
  const account = favoritesAccount(["f1"]);
  const { dialog } = show({ account });
  fireEvent.click(
    await panel(dialog, "GIPHY").findByRole("button", {
      name: "Add to favorites",
    }),
  );
  fireEvent.click(dialog().getByRole("tab", { name: "Favorites" }));
  const favorites = panel(dialog, "Favorites");
  await favorites.findByRole("button", { name: "Title a" });
  expect(titles(favorites)).toEqual(columnOrder(["a", "f1"]));
  expect(byId).toHaveBeenLastCalledWith(
    "key",
    ["a", "f1"],
    expect.any(AbortSignal),
  );
});

const pastedId = "xT4uQulxzV39haRFjG";

async function paste(dialog: () => ReturnType<typeof within>, text: string) {
  fireEvent.change(dialog().getByRole("searchbox"), {
    target: { value: text },
  });
  await new Promise((resolve) => setTimeout(resolve, 350));
}

test("a pasted GIPHY link shows that GIF alone, ready to star or insert", async () => {
  pages.mockResolvedValue(page(["a"], 10));
  const account = favoritesAccount();
  const { dialog, close } = show({ account });
  await dialog().findByRole("button", { name: "Title a" });
  await paste(dialog, `  https://giphy.com/gifs/my-upload-${pastedId}?ref=1  `);
  const tile = await dialog().findByRole("button", {
    name: `Title ${pastedId}`,
  });
  expect(byId).toHaveBeenCalledExactlyOnceWith(
    "key",
    [pastedId],
    expect.any(AbortSignal),
  );
  // No search was sent for the address.
  expect(pages).toHaveBeenCalledTimes(1);
  expect(titles(panel(dialog, "GIPHY"))).toEqual([`Title ${pastedId}`]);
  const star = starOf(panel(dialog, "GIPHY"), `Title ${pastedId}`);
  fireEvent.click(star);
  await waitFor(() =>
    expect(account.addGifFavorite).toHaveBeenCalledExactlyOnceWith(pastedId),
  );
  fireEvent.click(dialog().getByRole("tab", { name: "Favorites" }));
  await panel(dialog, "Favorites").findByRole("button", {
    name: `Title ${pastedId}`,
  });
  fireEvent.click(dialog().getByRole("tab", { name: "GIPHY" }));
  fireEvent.click(tile);
  expect(close).toHaveBeenCalledWith(
    `![Title ${pastedId}](https://media.giphy.com/media/${pastedId}/200.gif)`,
  );
});

test("a GIPHY link that names no GIF shows its own state without a request", async () => {
  pages.mockResolvedValue(page(["a"]));
  const { dialog } = show();
  await dialog().findByRole("button", { name: "Title a" });
  await paste(dialog, "https://giphy.com/clips/some-clip-abc123");
  await dialog().findByText("This GIPHY link doesn’t point to a GIF");
  expect(pages).toHaveBeenCalledTimes(1);
  expect(byId).not.toHaveBeenCalled();
});

test("a pasted GIF that GIPHY does not return is reported unavailable", async () => {
  pages.mockResolvedValue(page([]));
  byId.mockResolvedValueOnce([]);
  const { dialog } = show();
  await dialog().findByText("No GIFs found");
  await paste(
    dialog,
    `https://media2.giphy.com/media/v1.abc/${pastedId}/200.gif`,
  );
  await dialog().findByText("This GIF isn’t available");
  dialog().getByText("It may be private or removed.");
  expect(byId).toHaveBeenCalledExactlyOnceWith(
    "key",
    [pastedId],
    expect.any(AbortSignal),
  );
});

test("a pasted link uses the shared failure, Retry and offline states", async () => {
  pages.mockResolvedValue(page([]));
  byId.mockRejectedValueOnce("network");
  const { dialog, view, anchor, close, account } = show();
  await dialog().findByText("No GIFs found");
  await paste(dialog, `https://i.giphy.com/${pastedId}.gif`);
  const failure = await dialog().findByRole("alert");
  within(failure).getByText("Couldn’t load GIFs");
  fireEvent.click(within(failure).getByRole("button", { name: "Retry" }));
  await dialog().findByRole("button", { name: `Title ${pastedId}` });
  expect(byId).toHaveBeenCalledTimes(2);
  expect(pages).toHaveBeenCalledTimes(1);
  view.rerender(
    <ComposerGifPicker
      gifKey="key"
      account={account}
      anchor={anchor}
      keyboard
      language="en"
      online={false}
      close={close}
    />,
  );
  // Offline, a new link waits like a search and reads when the connection returns.
  await paste(dialog, `https://giphy.com/embed/${pastedId}x`);
  expect(byId).toHaveBeenCalledTimes(2);
  view.rerender(
    <ComposerGifPicker
      gifKey="key"
      account={account}
      anchor={anchor}
      keyboard
      language="en"
      online
      close={close}
    />,
  );
  await dialog().findByRole("button", { name: `Title ${pastedId}x` });
  expect(byId).toHaveBeenLastCalledWith(
    "key",
    [`${pastedId}x`],
    expect.any(AbortSignal),
  );
});

test("a link pasted while offline from the start shows the offline state", async () => {
  const { dialog } = show({ online: false });
  await paste(dialog, `https://giphy.com/gifs/${pastedId}`);
  dialog().getByText("GIFs can’t load offline");
  expect(byId).not.toHaveBeenCalled();
  expect(pages).not.toHaveBeenCalled();
});

test("other addresses and bare IDs are searched as typed", async () => {
  pages.mockResolvedValue(page(["a"]));
  const { dialog } = show();
  await dialog().findByRole("button", { name: "Title a" });
  for (const text of [pastedId, `https://tenor.com/view/${pastedId}`]) {
    await paste(dialog, text);
    await waitFor(() =>
      expect(pages).toHaveBeenLastCalledWith(
        "key",
        text,
        0,
        expect.any(AbortSignal),
      ),
    );
  }
  expect(byId).not.toHaveBeenCalled();
});

test("Russian labels for pasted links", async () => {
  pages.mockResolvedValue(page([]));
  byId.mockResolvedValueOnce([]);
  show({ language: "ru" });
  const dialog = () =>
    within(screen.getByRole("dialog", { name: "Вставить GIF" }));
  await dialog().findByText("GIF не найдены");
  await paste(dialog, "https://giphy.com/");
  await dialog().findByText("Эта ссылка GIPHY не ведёт на GIF");
  await paste(dialog, `https://giphy.com/gifs/${pastedId}`);
  await dialog().findByText("Этот GIF недоступен");
  dialog().getByText("Возможно, он закрыт или удалён.");
});
