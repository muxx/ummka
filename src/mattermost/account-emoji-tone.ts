import type {
  Configuration,
  Preference,
} from "../../vendor/mattermost/index.js";
import { isMattermostId } from "./model-fields.ts";
import { writeOwnPreferences } from "./preference-write.ts";
import type { StandardEmojiTone } from "./standard-emoji-picker.ts";

const category = "emoji";
const name = "emoji_skintone";
const tones = {
  default: true,
  "1F3FB": true,
  "1F3FC": true,
  "1F3FD": true,
  "1F3FE": true,
  "1F3FF": true,
} satisfies Record<StandardEmojiTone, true>;

function isEmojiTone(value: unknown): value is StandardEmojiTone {
  return typeof value === "string" && Object.hasOwn(tones, value);
}

export function projectEmojiTone(
  rows: readonly Preference[],
): StandardEmojiTone | null {
  const row = rows.find(
    (row) => row.category === category && row.name === name,
  );
  if (!row) return "default";
  return isEmojiTone(row.value) ? row.value : null;
}

export async function updateEmojiTonePreference(
  config: Configuration,
  userId: string,
  tone: StandardEmojiTone,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  if (!isMattermostId(userId))
    throw new TypeError("Invalid Mattermost account.");
  if (!isEmojiTone(tone)) throw new TypeError("Invalid Mattermost emoji tone.");
  return writeOwnPreferences(
    config,
    [{ userId, category, name, value: tone }],
    signal,
  );
}
