export type CustomEmojiImage =
  | { kind: "found"; image: Blob }
  | { kind: "missing" }
  | { kind: "disabled" };

type ImageRequest = {
  owner: AbortController;
  result: Promise<CustomEmojiImage>;
  readers: number;
};

const maxImages = 64;
const maxBytes = 4 * 1024 * 1024;

export function shareCustomEmojiImages(
  read: (id: string, signal: AbortSignal) => Promise<CustomEmojiImage>,
  lifetime: AbortSignal,
) {
  const pending = new Map<string, ImageRequest>();
  const ready = new Map<string, Blob>();
  let bytes = 0;
  lifetime.addEventListener(
    "abort",
    () => {
      ready.clear();
      bytes = 0;
      for (const { owner } of pending.values()) owner.abort(lifetime.reason);
      pending.clear();
    },
    { once: true },
  );

  function remember(id: string, image: Blob) {
    if (image.size > maxBytes) return;
    while (ready.size >= maxImages || bytes + image.size > maxBytes) {
      const oldest = ready.entries().next().value;
      if (!oldest) break;
      ready.delete(oldest[0]);
      bytes -= oldest[1].size;
    }
    ready.set(id, image);
    bytes += image.size;
  }

  function request(id: string) {
    const owner = new AbortController();
    const entry: ImageRequest = {
      owner,
      readers: 0,
      result: read(id, owner.signal)
        .then((result) => {
          if (pending.get(id) === entry && result.kind === "found")
            remember(id, result.image);
          return result;
        })
        .finally(() => {
          if (pending.get(id) === entry) pending.delete(id);
        }),
    };
    pending.set(id, entry);
    return entry;
  }

  return async (
    id: string,
    signal?: AbortSignal,
  ): Promise<CustomEmojiImage> => {
    const active = signal ? AbortSignal.any([lifetime, signal]) : lifetime;
    active.throwIfAborted();
    const cached = ready.get(id);
    if (cached) {
      ready.delete(id);
      ready.set(id, cached);
      return { kind: "found", image: cached };
    }

    const entry = pending.get(id) ?? request(id);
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
      if (active.aborted) abort();
      const result = await Promise.race([entry.result, cancelled]);
      active.throwIfAborted();
      return result;
    } finally {
      active.removeEventListener("abort", abort);
      release();
    }
  };
}
