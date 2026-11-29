import { expect, test, vi } from "vitest";
import {
  type CustomEmojiImage,
  shareCustomEmojiImages,
} from "./custom-emoji-images.ts";

const ready: CustomEmojiImage = { kind: "found", image: new Blob(["one"]) };

function fixture() {
  const owner = new AbortController();
  const reads: {
    signal: AbortSignal;
    resolve: (image: CustomEmojiImage) => void;
  }[] = [];
  const fetch = vi.fn(
    (_id: string, signal: AbortSignal) =>
      new Promise<CustomEmojiImage>((resolve) =>
        reads.push({ signal, resolve }),
      ),
  );
  const read = shareCustomEmojiImages(fetch, owner.signal);
  return { read, reads, fetch, owner };
}

test("two viewers share one image, and cancelling one keeps the other's stream alive", async () => {
  const { read, reads, fetch } = fixture();
  const first = new AbortController();
  const request = read("same", first.signal);
  const second = read("same");
  expect(fetch).toHaveBeenCalledOnce();
  first.abort("filter changed");
  await expect(request).rejects.toBe("filter changed");
  expect(reads[0].signal.aborted).toBe(false);
  reads[0].resolve(ready);
  await expect(second).resolves.toBe(ready);
  await expect(read("same")).resolves.toEqual(ready);
  expect(fetch).toHaveBeenCalledOnce();
});

test("the last cancellation aborts transport and a late response cannot replace a newer request", async () => {
  const { read, reads, fetch } = fixture();
  const first = new AbortController();
  const second = new AbortController();
  const left = read("same", first.signal);
  const right = read("same", second.signal);
  first.abort("first left");
  second.abort("second left");
  expect(reads[0].signal.aborted).toBe(true);
  const later = read("same");
  expect(fetch).toHaveBeenCalledTimes(2);
  reads[0].resolve(ready);
  await expect(left).rejects.toBe("first left");
  await expect(right).rejects.toBe("second left");
  const changed: CustomEmojiImage = { kind: "found", image: new Blob(["new"]) };
  reads[1].resolve(changed);
  await expect(later).resolves.toBe(changed);
  await expect(read("same")).resolves.toEqual(changed);
});

test("retiring the account cancels all viewers and does not publish its late bytes to a new account", async () => {
  const { read, reads, owner } = fixture();
  const first = read("same");
  const second = read("same");
  owner.abort("account closed");
  await expect(first).rejects.toBe("account closed");
  await expect(second).rejects.toBe("account closed");
  expect(reads[0].signal.aborted).toBe(true);
  reads[0].resolve(ready);
  await expect(read("same")).rejects.toBe("account closed");
  const independent = fixture();
  const present = independent.read("same");
  expect(independent.fetch).toHaveBeenCalledOnce();
  independent.reads[0].resolve({ kind: "missing" });
  await expect(present).resolves.toEqual({ kind: "missing" });
});

test("only successful images are retained and the byte budget releases older images", async () => {
  const local = new AbortController();
  const large: CustomEmojiImage = {
    kind: "found",
    image: new Blob([new Uint8Array(3 * 1024 * 1024)]),
  };
  const fetch = vi
    .fn<(id: string, signal: AbortSignal) => Promise<CustomEmojiImage>>()
    .mockResolvedValue(large)
    .mockResolvedValueOnce({ kind: "disabled" })
    .mockResolvedValueOnce({ kind: "missing" });
  const read = shareCustomEmojiImages(fetch, local.signal);
  await expect(read("a")).resolves.toEqual({ kind: "disabled" });
  await expect(read("a")).resolves.toEqual({ kind: "missing" });
  await expect(read("a")).resolves.toEqual(large);
  await expect(read("a")).resolves.toEqual(large);
  expect(fetch).toHaveBeenCalledTimes(3);
  await read("b");
  await read("a");
  expect(fetch.mock.calls.map(([id]) => id)).toEqual(["a", "a", "a", "b", "a"]);
});
