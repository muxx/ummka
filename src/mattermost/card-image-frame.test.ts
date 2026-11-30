import { invoke } from "@tauri-apps/api/core";
import { beforeEach, expect, test, vi } from "vitest";
import { openAccountRestConnection } from "./native-rest.ts";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const ipc = vi.mocked(invoke);
const target = { channelId: "c".repeat(26), postId: "p".repeat(26) };
const request = {
  updateAt: 4001,
  card: 2,
  role: "authorIcon" as const,
  maxWidth: 10,
  maxHeight: 10,
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function frame(sourceWidth = 32, sourceHeight = 48, format = 4) {
  const bytes = new ArrayBuffer(24);
  const header = new DataView(bytes);
  [sourceWidth, sourceHeight, format, 1, 1].forEach((part, field) => {
    header.setUint32(field * 4, part, true);
  });
  new Uint8Array(bytes, 20).set([50, 21, 72, 128]);
  return bytes;
}

async function account() {
  ipc.mockResolvedValueOnce(2);
  return openAccountRestConnection("https://example.org/team", "u".repeat(26));
}

beforeEach(() => ipc.mockReset());

test("the signed frame client sends selected coordinates and returns format, oriented size and no-copy RGBA", async () => {
  const signed = await account();
  const extra = {
    url: "https://example.invalid/image",
    authorization: "private",
  };
  ipc.mockResolvedValueOnce(9);
  const view = await signed.openCardImageView({ ...target, ...extra });
  expect(ipc).toHaveBeenLastCalledWith("open_card_image_view", {
    rid: 2,
    target,
  });
  const bytes = frame();
  ipc.mockResolvedValueOnce(17).mockResolvedValueOnce(bytes);
  const response = await view.readFrame({ ...request, ...extra });
  expect(response?.pixels.buffer).toBe(bytes);
  expect(response).toEqual({
    sourceWidth: 32,
    sourceHeight: 48,
    format: "image/webp",
    width: 1,
    height: 1,
    pixels: new Uint8ClampedArray([50, 21, 72, 128]),
  });
  expect(ipc).toHaveBeenLastCalledWith("read_card_image_frame", {
    rid: 2,
    view: 9,
    operation: 17,
    request: { card: 2, role: "authorIcon", maxWidth: 10, maxHeight: 10 },
  });
  ipc.mockResolvedValueOnce(18).mockResolvedValueOnce(new ArrayBuffer(0));
  await expect(view.readFrame(request)).resolves.toBeNull();
});

test("rejects oversized source dimensions and truncated binary headers", async () => {
  const signed = await account();
  ipc.mockResolvedValueOnce(9);
  const view = await signed.openCardImageView(target);
  for (const bytes of [
    frame(0, 12),
    frame(10000, 4000),
    frame().slice(0, 15),
  ]) {
    ipc
      .mockResolvedValueOnce(17)
      .mockResolvedValueOnce(bytes)
      .mockResolvedValueOnce(undefined);
    await expect(view.readFrame(request)).rejects.toBeInstanceOf(RangeError);
  }
  for (const invalid of [
    { ...request, updateAt: -1 },
    { ...request, card: 0x100000000 },
    { ...request, maxHeight: 0 },
  ])
    await expect(view.readFrame(invalid)).rejects.toBeInstanceOf(Error);
  expect(
    ipc.mock.calls.filter(([name]) => name === "read_card_image_frame"),
  ).toHaveLength(3);
});

test("rejects an unknown format tag even with valid dimensions and RGBA", async () => {
  const signed = await account();
  ipc.mockResolvedValueOnce(9);
  const view = await signed.openCardImageView(target);
  ipc
    .mockResolvedValueOnce(17)
    .mockResolvedValueOnce(frame(32, 48, 227))
    .mockResolvedValueOnce(undefined);
  await expect(view.readFrame(request)).rejects.toThrow(
    "Unknown card image format",
  );
  expect(ipc).toHaveBeenLastCalledWith("cancel_card_image_frame", {
    rid: 2,
    view: 9,
    operation: 17,
  });
});

test("retiring the account during open releases the late native view", async () => {
  const signed = await account();
  const opening = deferred<number>();
  ipc.mockReturnValueOnce(opening.promise);
  const view = signed.openCardImageView(target);
  ipc.mockResolvedValueOnce(undefined).mockResolvedValueOnce(undefined);
  await signed.close();
  opening.resolve(9);
  await expect(view).rejects.toBe("cancelled");
  expect(ipc).toHaveBeenLastCalledWith("close_card_image_view", {
    rid: 2,
    view: 9,
  });
});

test("ending one view cancels late preparation and keeps the other view usable", async () => {
  const signed = await account();
  const stop = new AbortController();
  ipc.mockResolvedValueOnce(9).mockResolvedValueOnce(10);
  const first = await signed.openCardImageView(target, stop.signal);
  const second = await signed.openCardImageView(target);
  const prepared = deferred<number>();
  ipc.mockReturnValueOnce(prepared.promise);
  const cancelled = first.readFrame(request);
  ipc.mockResolvedValueOnce(undefined).mockResolvedValueOnce(undefined);
  stop.abort("leave");
  prepared.resolve(17);
  await expect(cancelled).rejects.toBe("leave");
  await first.close();
  expect(ipc).toHaveBeenCalledWith("close_card_image_view", {
    rid: 2,
    view: 9,
  });
  expect(ipc).toHaveBeenCalledWith("cancel_card_image_frame", {
    rid: 2,
    view: 9,
    operation: 17,
  });
  expect(
    ipc.mock.calls.filter(([name]) => name === "close_card_image_view"),
  ).toHaveLength(1);
  ipc.mockResolvedValueOnce(18).mockResolvedValueOnce(frame());
  expect((await second.readFrame(request))?.sourceWidth).toBe(32);
});
