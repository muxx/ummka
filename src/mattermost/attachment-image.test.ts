import { invoke } from "@tauri-apps/api/core";
import { beforeEach, expect, test, vi } from "vitest";
import type { AttachmentImageRequest } from "./attachment-image.ts";
import { openAccountRestConnection } from "./native-rest.ts";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const ipc = vi.mocked(invoke);
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { resolve, promise };
}
const request: AttachmentImageRequest = {
  fileId: "f".repeat(26),
  access: "cache",
  variant: "thumbnail",
  maxWidth: 4,
  maxHeight: 2,
};
function frame(w: number, h: number, payload: number) {
  const bytes = new ArrayBuffer(8 + payload);
  const view = new DataView(bytes);
  view.setInt32(0, w, true);
  view.setInt32(4, h, true);
  return bytes;
}
async function account() {
  ipc.mockResolvedValueOnce(9);
  return openAccountRestConnection("https://example.org", "u".repeat(26));
}
beforeEach(() => ipc.mockReset());

test("returns a no-copy RGBA view of precisely the selected cached image", async () => {
  const signed = await account();
  const bytes = frame(2, 1, 8);
  new Uint8Array(bytes, 8).set([23, 42, 70, 85, 0, 10, 30, 255]);
  ipc.mockResolvedValueOnce(17).mockResolvedValueOnce(bytes);
  const image = await signed.readAttachmentImage(request);
  expect(image?.pixels.buffer).toBe(bytes);
  expect(image).toEqual({
    width: 2,
    height: 1,
    pixels: new Uint8ClampedArray([23, 42, 70, 85, 0, 10, 30, 255]),
  });
  expect(ipc).toHaveBeenLastCalledWith("read_attachment_image", {
    rid: 9,
    operation: 17,
    request,
  });
  ipc.mockResolvedValueOnce(18).mockResolvedValueOnce(new ArrayBuffer(0));
  expect(await signed.readAttachmentImage(request)).toBeNull();
});

test("rejects the original, bad bounds, overlong or partial frames and an impossible obtain miss", async () => {
  const signed = await account();
  for (const bad of [
    { ...request, fileId: "../../image" },
    { ...request, variant: "original" as "thumbnail" },
    { ...request, maxWidth: 0 },
    { ...request, maxHeight: 3.2 },
    { ...request, maxHeight: Infinity },
  ])
    await expect(signed.readAttachmentImage(bad)).rejects.toBeInstanceOf(Error);
  expect(ipc).toHaveBeenCalledTimes(1);
  for (const bytes of [
    frame(2, 2, 15),
    frame(2, 2, 17),
    frame(-3, 1, 0),
    frame(5, 1, 20),
    frame(1, 3, 12),
    new ArrayBuffer(4),
  ]) {
    ipc
      .mockResolvedValueOnce(17)
      .mockResolvedValueOnce(bytes)
      .mockResolvedValueOnce(undefined);
    await expect(signed.readAttachmentImage(request)).rejects.toBeInstanceOf(
      RangeError,
    );
  }
  ipc
    .mockResolvedValueOnce(18)
    .mockResolvedValueOnce(new ArrayBuffer(0))
    .mockResolvedValueOnce(undefined);
  await expect(
    signed.readAttachmentImage({ ...request, access: "obtain" }),
  ).rejects.toBeInstanceOf(RangeError);
  ipc
    .mockResolvedValueOnce(19)
    .mockResolvedValueOnce(frame(2048, 1024, 0))
    .mockResolvedValueOnce(undefined);
  await expect(
    signed.readAttachmentImage({ ...request, maxWidth: 2048, maxHeight: 1024 }),
  ).rejects.toBeInstanceOf(RangeError);
});

test("cancels an already prepared native operation and discards late completion", async () => {
  const signed = await account();
  const abort = new AbortController();
  const prepare = deferred<number>();
  ipc.mockReturnValueOnce(prepare.promise).mockResolvedValueOnce(undefined);
  const pending = signed.readAttachmentImage(request, abort.signal);
  abort.abort();
  prepare.resolve(17);
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(ipc).toHaveBeenLastCalledWith("cancel_attachment_image", {
    rid: 9,
    operation: 17,
  });
  const stop = new AbortController();
  const received = deferred<ArrayBuffer>();
  ipc
    .mockResolvedValueOnce(18)
    .mockReturnValueOnce(received.promise)
    .mockResolvedValueOnce(undefined);
  const active = signed.readAttachmentImage(request, stop.signal);
  await vi.waitFor(() =>
    expect(ipc).toHaveBeenLastCalledWith("read_attachment_image", {
      rid: 9,
      operation: 18,
      request,
    }),
  );
  stop.abort();
  received.resolve(frame(1, 1, 4));
  await expect(active).rejects.toMatchObject({ name: "AbortError" });
  expect(
    ipc.mock.calls.filter(([name]) => name === "cancel_attachment_image"),
  ).toHaveLength(2);
});

test("retiring the signed connection cancels its image request without a caller signal", async () => {
  const signed = await account();
  const received = deferred<ArrayBuffer>();
  ipc.mockResolvedValueOnce(18).mockReturnValueOnce(received.promise);
  const image = signed.readAttachmentImage(request);
  await vi.waitFor(() =>
    expect(ipc).toHaveBeenLastCalledWith("read_attachment_image", {
      rid: 9,
      operation: 18,
      request,
    }),
  );
  ipc.mockResolvedValueOnce(undefined).mockResolvedValueOnce(undefined);
  await signed.close();
  received.resolve(frame(1, 1, 4));
  await expect(image).rejects.toBe("cancelled");
  expect(ipc).toHaveBeenCalledWith("cancel_attachment_image", {
    rid: 9,
    operation: 18,
  });
});
