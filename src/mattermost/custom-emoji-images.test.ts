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

test("reopening two pages of small custom emoji reuses every image", async () => {
  const fetch = vi.fn(async () => ready);
  const read = shareCustomEmojiImages(fetch, new AbortController().signal);
  const ids = Array.from({ length: 96 }, (_, index) => String(index));
  for (const id of ids) await read(id);
  expect(fetch).toHaveBeenCalledTimes(ids.length);
  for (const id of ids) await read(id);
  expect(fetch).toHaveBeenCalledTimes(ids.length);
});

test("retains 1024 small images and evicts the least recently used at 1025", async () => {
  const fetch = vi.fn(async () => ready);
  const read = shareCustomEmojiImages(fetch, new AbortController().signal);
  for (let i = 0; i < 1024; i++) await read(String(i));
  for (let i = 0; i < 1024; i++) await read(String(i));
  expect(fetch).toHaveBeenCalledTimes(1024);
  await read("0");
  await read("1024");
  await read("0");
  expect(fetch).toHaveBeenCalledTimes(1025);
  await read("1");
  expect(fetch).toHaveBeenCalledTimes(1026);
});

test("only successful images are retained and the byte budget releases older images", async () => {
  const local = new AbortController();
  const large: CustomEmojiImage = {
    kind: "found",
    image: new Blob([new Uint8Array(7 * 1024 * 1024)]),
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

test("reuses a displayed image URL and revokes it after eviction or account retirement", async () => {
  const create = vi
    .fn()
    .mockReturnValueOnce("blob:first")
    .mockReturnValueOnce("blob:second");
  const revoke = vi.fn();
  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL = create;
      static revokeObjectURL = revoke;
    },
  );
  try {
    const owner = new AbortController();
    const image = new Blob([new Uint8Array(7 * 1024 * 1024)]);
    const read = shareCustomEmojiImages(
      async () => ({ kind: "found", image }),
      owner.signal,
    );
    expect(read.borrow("a")).toBeUndefined();
    await read("a");
    const first = read.borrow("a");
    if (!first) throw Error("The confirmed image was not cached");
    first.release();
    const reopened = read.borrow("a");
    if (!reopened) throw Error("The confirmed image was not reused");
    expect(reopened.url).toBe(first.url);
    expect(create).toHaveBeenCalledExactlyOnceWith(image);
    await read("b");
    expect(read.borrow("a")).toBeUndefined();
    expect(revoke).not.toHaveBeenCalled();
    reopened.release();
    reopened.release();
    expect(revoke.mock.calls).toEqual([["blob:first"]]);

    const second = read.borrow("b");
    expect(second?.url).toBe("blob:second");
    owner.abort();
    expect(read.borrow("b")).toBeUndefined();
    second?.release();
    expect(revoke.mock.calls).toEqual([["blob:first"], ["blob:second"]]);
  } finally {
    vi.unstubAllGlobals();
  }
});

test("confirmed deletion revokes a borrowed URL even after eviction", async () => {
  const revoke = vi.fn();
  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL = vi.fn(() => "blob:evicted");
      static revokeObjectURL = revoke;
    },
  );
  try {
    const owner = new AbortController();
    const image = new Blob([new Uint8Array(7 * 1024 * 1024)]);
    const read = shareCustomEmojiImages(
      async () => ({ kind: "found", image }),
      owner.signal,
    );
    await read("a");
    const borrowed = read.borrow("a");
    expect(borrowed?.url).toBe("blob:evicted");
    await read("b");
    expect(read.borrow("a")).toBeUndefined();
    expect(revoke).not.toHaveBeenCalled();
    read.invalidate("a");
    expect(revoke).toHaveBeenCalledExactlyOnceWith("blob:evicted");
    borrowed?.release();
    owner.abort();
    expect(revoke).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
  }
});

test("confirmed deletion between a response and its reader cancels delivery", async () => {
  const owner = new AbortController();
  const image = new Blob(["first"]);
  let deliver!: (value: { kind: "found"; image: Blob }) => void;
  const response = new Promise<{ kind: "found"; image: Blob }>((resolve) => {
    deliver = resolve;
  });
  const read = shareCustomEmojiImages(() => response, owner.signal);
  const observed = read("a");
  deliver({ kind: "found", image });
  await Promise.resolve();
  await Promise.resolve();
  read.invalidate("a");
  await expect(observed).rejects.toMatchObject({ name: "AbortError" });
  owner.abort();
});
