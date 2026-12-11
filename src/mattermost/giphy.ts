import { invoke } from "@tauri-apps/api/core";

/** One GIPHY result reduced by the host. Every address is HTTPS on giphy.com. */
export type GifResult = {
  id: string;
  title: string;
  /** The `fixed_height` rendition the official picker inserts. */
  url: string;
  preview: { url: string; width: number; height: number; still?: string };
};

export type GifPage = { results: GifResult[]; nextOffset: number | null };

/** A GIPHY ID as the host accepts it: 1 to 64 ASCII letters and digits. */
export function isGifId(id: unknown): id is string {
  return typeof id === "string" && /^[0-9A-Za-z]{1,64}$/.test(id);
}

async function withOperation<T>(
  signal: AbortSignal,
  read: (operation: number) => Promise<T>,
) {
  signal.throwIfAborted();
  const operation = await invoke<number>("prepare_giphy_request");
  const cancel = () =>
    void invoke("cancel_giphy_request", { operation }).catch(() => {});
  if (signal.aborted) {
    cancel();
    signal.throwIfAborted();
  }
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const result = await read(operation);
    signal.throwIfAborted();
    return result;
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}

/** Trending GIFs for an empty term, otherwise a search for the exact term. */
export function readGifPage(
  key: string,
  term: string,
  offset: number,
  signal: AbortSignal,
) {
  return withOperation(signal, (operation) =>
    invoke<GifPage>("read_giphy_page", {
      operation,
      query: { key, term, offset },
    }),
  );
}

/** Favorites read again by ID, in the order of `ids`. Removed GIFs are absent. */
export function readGifsById(
  key: string,
  ids: readonly string[],
  signal: AbortSignal,
) {
  return withOperation(signal, (operation) =>
    invoke<GifResult[]>("read_giphy_gifs", {
      operation,
      query: { key, ids },
    }),
  );
}

function imageType(bytes: Uint8Array) {
  const text = String.fromCharCode(...bytes.subarray(0, 12));
  if (text.startsWith("GIF8")) return "image/gif";
  if (text.startsWith("\x89PNG")) return "image/png";
  if (text.startsWith("RIFF") && text.slice(8) === "WEBP") return "image/webp";
  return "image/jpeg";
}

export async function readGifPreview(url: string, signal: AbortSignal) {
  const bytes = new Uint8Array(
    await withOperation(signal, (operation) =>
      invoke<ArrayBuffer>("read_giphy_preview", { operation, url }),
    ),
  );
  return new Blob([bytes], { type: imageType(bytes) });
}
