import { invoke } from "@tauri-apps/api/core";
import { beforeEach, expect, test, vi } from "vitest";
import { isGifId, readGifPage, readGifPreview, readGifsById } from "./giphy.ts";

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
