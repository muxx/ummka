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

export type GiphyLink =
  | { kind: "gif"; id: string }
  /** A giphy.com address that names no GIF, such as a profile or a clip. */
  | { kind: "unrecognized" };

function lastSegmentId(segment: string) {
  return segment.slice(segment.lastIndexOf("-") + 1);
}

/**
 * The GIF ID in a pasted giphy.com address, or null for any other text. Only
 * the address text is read: the page is never loaded and redirects never
 * followed, so short links such as gph.is are not supported.
 */
export function giphyLink(text: string): GiphyLink | null {
  let url: URL;
  try {
    url = new URL(text.trim());
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  if (
    (url.protocol !== "https:" && url.protocol !== "http:") ||
    (host !== "giphy.com" && !host.endsWith(".giphy.com"))
  )
    return null;
  const segments = url.pathname.split("/").filter(Boolean);
  const [first] = segments;
  const file = segments.at(-1) ?? "";
  let id: string | undefined;
  if ((first === "gifs" || first === "stickers") && segments.length === 2)
    // /gifs/<slug>-<ID> or /gifs/<ID>
    id = lastSegmentId(file);
  else if (first === "embed" && segments.length === 2) id = file;
  else if (first === "media" && segments.length >= 3 && file.includes("."))
    // /media/<ID>/giphy.gif or /media/v1.<token>/<ID>/200.gif
    id = segments.at(-2);
  else if (segments.length === 1 && /^[^.]+\.[a-z0-9]+$/i.test(file))
    // i.giphy.com/<ID>.gif
    id = file.slice(0, file.indexOf("."));
  return isGifId(id) ? { kind: "gif", id } : { kind: "unrecognized" };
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
