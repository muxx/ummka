import {
  AppErrorFromJSON,
  type Configuration,
  type Emoji,
  EmojiApi,
  ResponseError,
} from "../../vendor/mattermost/index.js";
import type { CustomEmojiImage } from "./custom-emoji-images.ts";
import {
  isMattermostEmojiName,
  isMattermostId,
  isMattermostTime,
} from "./model-fields.ts";

type CustomEmojiLookup =
  | { kind: "found"; emoji: Emoji }
  | { kind: "missing" }
  | { kind: "disabled" };
type CustomEmojiCatalog =
  | { kind: "ready"; emoji: Emoji[] }
  | { kind: "disabled" };
export type CustomEmojiPage = { page: number; perPage: number };

const disabled = "api.emoji.disabled.app_error";

export function isActiveCustomEmoji(
  emoji: Emoji | null | undefined,
): emoji is Emoji {
  return (
    !!emoji &&
    isMattermostEmojiName(emoji.name) &&
    isMattermostId(emoji.id) &&
    typeof emoji.creatorId === "string" &&
    isMattermostTime(emoji.createAt, 1) &&
    isMattermostTime(emoji.updateAt, 1) &&
    emoji.deleteAt === 0
  );
}

async function knownProblem(
  error: unknown,
  statuses: readonly number[],
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  if (!(error instanceof ResponseError)) return;
  const { response } = error;
  if (!statuses.includes(response.status)) return;
  // The caller keeps the original response for an unrelated HTTP error.
  let wire: unknown;
  try {
    wire = await response.clone().json();
  } catch {
    signal?.throwIfAborted();
    return;
  }
  signal?.throwIfAborted();
  const cause = AppErrorFromJSON(wire);
  if (cause?.statusCode === response.status) return cause;
}

export async function readCustomEmoji(
  config: Configuration,
  name: string,
  signal?: AbortSignal,
): Promise<CustomEmojiLookup> {
  signal?.throwIfAborted();
  if (!isMattermostEmojiName(name))
    throw new TypeError("Invalid Mattermost custom emoji name.");
  let emoji: Emoji;
  try {
    emoji = await new EmojiApi(config).getEmojiByName(
      { emojiName: name },
      { signal },
    );
  } catch (error) {
    const cause = await knownProblem(error, [404, 501], signal);
    if (
      cause?.statusCode === 404 &&
      cause.id === "app.emoji.get_by_name.no_result"
    )
      return { kind: "missing" };
    if (cause?.statusCode === 501 && cause.id === disabled)
      return { kind: "disabled" };
    throw error;
  }
  signal?.throwIfAborted();
  if (!isActiveCustomEmoji(emoji) || emoji.name !== name)
    throw new TypeError("Invalid active Mattermost custom emoji.");
  return { kind: "found", emoji };
}

async function readCatalog(
  read: () => Promise<{ raw: Response; value: () => Promise<Emoji[]> }>,
  disabledStatus: number,
  signal?: AbortSignal,
): Promise<CustomEmojiCatalog> {
  try {
    const response = await read();
    if (response.raw.status !== 200) {
      void response.raw.body?.cancel().catch(() => {});
      throw new TypeError("Invalid Mattermost custom emoji catalog response.");
    }
    const emoji = await response.value();
    signal?.throwIfAborted();
    if (!Array.isArray(emoji) || !emoji.every(isActiveCustomEmoji))
      throw new TypeError("Invalid active Mattermost custom emoji catalog.");
    return { kind: "ready", emoji };
  } catch (error) {
    const cause = await knownProblem(error, [disabledStatus], signal);
    if (cause?.statusCode === disabledStatus && cause.id === disabled)
      return { kind: "disabled" };
    throw error;
  }
}

export async function readCustomEmojiPage(
  config: Configuration,
  { page, perPage }: CustomEmojiPage,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  if (
    !Number.isSafeInteger(page) ||
    page < 0 ||
    !Number.isSafeInteger(perPage) ||
    perPage < 1 ||
    perPage > 200
  )
    throw new TypeError("Invalid Mattermost custom emoji page.");
  return readCatalog(
    () =>
      new EmojiApi(config).getEmojiListRaw(
        { page, perPage, sort: "name" },
        { signal },
      ),
    501,
    signal,
  );
}

export async function searchCustomEmoji(
  config: Configuration,
  term: string,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  if (typeof term !== "string" || term === "")
    throw new TypeError("Invalid Mattermost custom emoji search term.");
  return readCatalog(
    () =>
      new EmojiApi(config).searchEmojiRaw(
        { searchEmojiRequest: { term, prefixOnly: false } },
        { signal },
      ),
    403,
    signal,
  );
}

export async function readCustomEmojiImage(
  config: Configuration,
  emojiId: string,
  signal?: AbortSignal,
): Promise<CustomEmojiImage> {
  signal?.throwIfAborted();
  if (!isMattermostId(emojiId))
    throw new TypeError("Invalid Mattermost custom emoji ID.");
  try {
    const response = await new EmojiApi(config).getEmojiImageRaw(
      { emojiId },
      { signal },
    );
    const mime = response.raw.headers
      .get("content-type")
      ?.split(";", 1)[0]
      ?.trim();
    if (
      response.raw.status !== 200 ||
      !mime ||
      !/^image\/(png|jpeg|gif|webp|bmp|tiff)$/iu.test(mime)
    ) {
      void response.raw.body?.cancel().catch(() => {});
      throw new TypeError("Invalid Mattermost custom emoji image response.");
    }
    const image = await response.value();
    signal?.throwIfAborted();
    if (image.size === 0)
      throw new TypeError("Mattermost returned an empty custom emoji image.");
    return { kind: "found", image };
  } catch (error) {
    const cause = await knownProblem(error, [404, 501], signal);
    if (cause?.statusCode === 404 && cause.id === "app.emoji.get.no_result")
      return { kind: "missing" };
    if (cause?.statusCode === 501 && cause.id === disabled)
      return { kind: "disabled" };
    throw error;
  }
}
