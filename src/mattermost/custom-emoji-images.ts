export type CustomEmojiImage =
  | { kind: "found"; image: Blob }
  | { kind: "missing" }
  | { kind: "disabled" };

type ImageRequest = {
  owner: AbortController;
  result: Promise<CustomEmojiImage>;
  readers: number;
};
type StoredImage = {
  id: string;
  image: Blob;
  cached: boolean;
  readers: number;
  url?: string;
};

// A picker page contains 48 tiles. Keep several viewed pages across opens.
const maxImages = 1024;
const maxBytes = 12 * 1024 * 1024;

export function shareCustomEmojiImages(
  read: (id: string, signal: AbortSignal) => Promise<CustomEmojiImage>,
  lifetime: AbortSignal,
  missing?: (id: string) => void,
) {
  const pending = new Map<string, ImageRequest>();
  const ready = new Map<string, StoredImage>();
  const urls = new Set<StoredImage>();
  let bytes = 0;
  function revoke(image: StoredImage) {
    if (image.url) URL.revokeObjectURL(image.url);
    image.url = undefined;
    urls.delete(image);
  }
  lifetime.addEventListener(
    "abort",
    () => {
      for (const image of urls) revoke(image);
      ready.clear();
      bytes = 0;
      for (const { owner } of pending.values()) owner.abort(lifetime.reason);
      pending.clear();
    },
    { once: true },
  );

  function invalidate(id: string) {
    const cached = ready.get(id);
    if (cached) {
      ready.delete(id);
      bytes -= cached.image.size;
      cached.cached = false;
    }
    for (const image of urls) if (image.id === id) revoke(image);
    const entry = pending.get(id);
    if (entry) {
      pending.delete(id);
      entry.owner.abort(new DOMException("Emoji image removed", "AbortError"));
    }
  }

  function remember(id: string, image: Blob) {
    if (image.size > maxBytes) return;
    while (ready.size >= maxImages || bytes + image.size > maxBytes) {
      const oldest = ready.entries().next().value;
      if (!oldest) break;
      const [id, stored] = oldest;
      ready.delete(id);
      bytes -= stored.image.size;
      stored.cached = false;
      if (!stored.readers) revoke(stored);
    }
    ready.set(id, { id, image, cached: true, readers: 0 });
    bytes += image.size;
  }

  function request(id: string) {
    const owner = new AbortController();
    const entry: ImageRequest = {
      owner,
      readers: 0,
      result: read(id, owner.signal).then((result) => {
        if (pending.get(id) === entry) {
          if (result.kind === "found") remember(id, result.image);
          if (result.kind === "missing") {
            pending.delete(id);
            missing?.(id);
          }
        }
        return result;
      }),
    };
    pending.set(id, entry);
    return entry;
  }

  function cachedImage(id: string) {
    const cached = lifetime.aborted ? undefined : ready.get(id);
    if (cached) {
      ready.delete(id);
      ready.set(id, cached);
    }
    return cached;
  }

  function borrow(id: string) {
    const cached = cachedImage(id);
    if (!cached) return;
    cached.url ??= URL.createObjectURL(cached.image);
    urls.add(cached);
    cached.readers++;
    let active = true;
    return {
      url: cached.url,
      release() {
        if (!active) return;
        active = false;
        cached.readers--;
        if (!cached.cached && !cached.readers) revoke(cached);
      },
    };
  }

  async function readShared(
    id: string,
    signal?: AbortSignal,
  ): Promise<CustomEmojiImage> {
    lifetime.throwIfAborted();
    signal?.throwIfAborted();
    const cached = cachedImage(id);
    if (cached) return { kind: "found", image: cached.image };

    const entry = pending.get(id) ?? request(id);
    const active = AbortSignal.any(
      signal
        ? [lifetime, entry.owner.signal, signal]
        : [lifetime, entry.owner.signal],
    );
    entry.readers++;
    // The shared fetch stays alive as long as at least one reader still needs it.
    let attached = true;
    function release() {
      if (!attached) return;
      attached = false;
      entry.readers--;
      if (entry.readers === 0 && pending.get(id) === entry) {
        pending.delete(id);
        entry.owner.abort(active.reason);
      }
    }
    let abort!: () => void;
    const cancelled = new Promise<never>((_resolve, reject) => {
      abort = () => {
        release();
        reject(active.reason);
      };
      active.addEventListener("abort", abort, { once: true });
    });
    try {
      // Keep the request visible to invalidation until its last reader settles.
      if (active.aborted) abort();
      const result = await Promise.race([entry.result, cancelled]);
      active.throwIfAborted();
      return result;
    } finally {
      active.removeEventListener("abort", abort);
      release();
    }
  }

  return Object.assign(readShared, { borrow, invalidate });
}
