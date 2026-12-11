import { invoke } from "@tauri-apps/api/core";
import { beforeEach, expect, test, vi } from "vitest";
import {
  giphyLink,
  isGifId,
  readGifPage,
  readGifPreview,
  readGifsById,
} from "./giphy.ts";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const ipc = vi.mocked(invoke);

beforeEach(() => ipc.mockReset());

test("sends the typed term to the host unchanged, including a channel filter", async () => {
  const page = { results: [], nextOffset: null };
  ipc.mockResolvedValueOnce(7).mockResolvedValueOnce(page);
  await expect(
    readGifPage("key", "@giphy happy cat", 20, new AbortController().signal),
  ).resolves.toBe(page);
  expect(ipc.mock.calls).toEqual([
    ["prepare_giphy_request"],
    [
      "read_giphy_page",
      {
        operation: 7,
        query: { key: "key", term: "@giphy happy cat", offset: 20 },
      },
    ],
  ]);
});

test("cancels the host read when the caller aborts", async () => {
  let finish!: (value: unknown) => void;
  ipc.mockImplementation(async (command) => {
    if (command === "prepare_giphy_request") return 3;
    if (command === "read_giphy_page")
      return new Promise((resolve) => {
        finish = resolve;
      });
    return undefined;
  });
  const reader = new AbortController();
  const read = readGifPage("key", "", 0, reader.signal);
  await vi.waitFor(() =>
    expect(ipc).toHaveBeenCalledWith("read_giphy_page", expect.anything()),
  );
  reader.abort("closed");
  expect(ipc).toHaveBeenCalledWith("cancel_giphy_request", { operation: 3 });
  finish({ results: [], nextOffset: null });
  await expect(read).rejects.toBe("closed");

  ipc.mockClear();
  await expect(
    readGifPage("key", "", 0, AbortSignal.abort("gone")),
  ).rejects.toBe("gone");
  expect(ipc).not.toHaveBeenCalled();
});

test("labels preview bytes by their image signature", async () => {
  const signal = new AbortController().signal;
  for (const [bytes, type] of [
    ["GIF89a", "image/gif"],
    ["\x89PNG\r\n\x1a\n", "image/png"],
    ["RIFF\0\0\0\0WEBP", "image/webp"],
    ["\xff\xd8\xff", "image/jpeg"],
  ]) {
    ipc
      .mockResolvedValueOnce(1)
      .mockResolvedValueOnce(
        Uint8Array.from(bytes, (c) => c.charCodeAt(0)).buffer,
      );
    const blob = await readGifPreview("https://media.giphy.com/a.gif", signal);
    expect(blob.type).toBe(type);
    expect(blob.size).toBe(bytes.length);
  }
  expect(ipc).toHaveBeenCalledWith("read_giphy_preview", {
    operation: 1,
    url: "https://media.giphy.com/a.gif",
  });
});

test("reads favorites by ID through the host in one request", async () => {
  const gifs = [{ id: "b" }, { id: "a" }];
  ipc.mockResolvedValueOnce(4).mockResolvedValueOnce(gifs);
  await expect(
    readGifsById("key", ["b", "gone", "a"], new AbortController().signal),
  ).resolves.toBe(gifs);
  expect(ipc.mock.calls).toEqual([
    ["prepare_giphy_request"],
    [
      "read_giphy_gifs",
      { operation: 4, query: { key: "key", ids: ["b", "gone", "a"] } },
    ],
  ]);
});

test("recognizes the GIPHY IDs the host accepts", () => {
  for (const id of ["a", "xT4uQulxzV39haRFjG", "Z".repeat(64)])
    expect(isGifId(id)).toBe(true);
  for (const id of ["", "a-b", "a,b", "../x", "ид", "Z".repeat(65), 7, null])
    expect(isGifId(id)).toBe(false);
});

test("finds the GIF ID in each kind of pasted GIPHY address", () => {
  const id = "xT4uQulxzV39haRFjG";
  for (const address of [
    `https://giphy.com/gifs/funny-cat-dance-${id}`,
    `https://giphy.com/gifs/${id}`,
    `https://giphy.com/gifs/${id}/`,
    `https://www.giphy.com/gifs/my-own-upload-${id}?utm_source=share#top`,
    `http://giphy.com/gifs/cat-${id}`,
    `https://giphy.com/stickers/hello-wave-${id}`,
    `https://giphy.com/stickers/${id}`,
    `https://giphy.com/embed/${id}`,
    `https://giphy.com/embed/${id}?video=0`,
    `https://media.giphy.com/media/${id}/giphy.gif`,
    `https://media0.giphy.com/media/v1.Y2lkPTc5MGI3NjEx/${id}/200.gif?cid=a&rid=200.gif&ct=g`,
    `https://media4.giphy.com/media/v1.Y2lkPTc5MGI3NjEx/${id}/giphy.webp#x`,
    `https://i.giphy.com/${id}.gif`,
    `https://i.giphy.com/${id}.webp?x=1`,
    `https://i.giphy.com/media/${id}/giphy.gif`,
    `  https://GIPHY.com/gifs/cat-${id}  `,
  ])
    expect(giphyLink(address), address).toEqual({ kind: "gif", id });
});

test("a giphy.com address without a GIF ID is recognized as unusable", () => {
  for (const address of [
    "https://giphy.com",
    "https://giphy.com/",
    "https://giphy.com/clips/some-clip-abc123",
    "https://giphy.com/someaccount",
    "https://giphy.com/channel/someaccount",
    "https://giphy.com/search/cats",
    "https://giphy.com/gifs/",
    "https://giphy.com/gifs/cat-bad_id",
    "https://giphy.com/gifs/a/b",
    "https://media.giphy.com/media/giphy.gif",
    `https://i.giphy.com/${"a".repeat(65)}.gif`,
  ])
    expect(giphyLink(address), address).toEqual({ kind: "unrecognized" });
});

test("other text stays a search", () => {
  for (const text of [
    "",
    "cat",
    "xT4uQulxzV39haRFjG",
    "@giphy happy",
    "giphy.com/gifs/cat-xT4uQulxzV39haRFjG",
    "https://giphy.com.example.test/gifs/cat-xT4uQulxzV39haRFjG",
    "https://notgiphy.com/gifs/cat-xT4uQulxzV39haRFjG",
    "https://gph.is/g/abc",
    "ftp://giphy.com/gifs/cat-xT4uQulxzV39haRFjG",
    "https://tenor.com/view/cat-123",
  ])
    expect(giphyLink(text), text).toBeNull();
});
