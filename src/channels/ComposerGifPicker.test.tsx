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
} from "../mattermost/giphy.ts";
import { ComposerGifPicker } from "./ComposerGifPicker.tsx";
import "./workspace-dom.test-utils.ts";

vi.mock("../mattermost/giphy.ts", () => ({
  readGifPage: vi.fn(),
  readGifPreview: vi.fn(),
}));
const pages = vi.mocked(readGifPage);
const previews = vi.mocked(readGifPreview);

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
  const view = render(
    <ComposerGifPicker
      gifKey="key"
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
  return { anchor, close, view, dialog };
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
  const { dialog, view, anchor, close } = show({ online: false });
  dialog().getByText("GIFs can’t load offline");
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(pages).not.toHaveBeenCalled();
  view.rerender(
    <ComposerGifPicker
      gifKey="key"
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
});
