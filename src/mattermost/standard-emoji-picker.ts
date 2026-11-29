import picker from "../../vendor/emoji/picker.json" with { type: "json" };
import directory from "../../vendor/emoji/standard.json" with { type: "json" };
import { findStandardEmoji } from "./standard-emoji.ts";

type PickerEmoji = { readonly primaryName: string; readonly glyph: string };

const toneSlot = {
  "1F3FB": 0,
  "1F3FC": 1,
  "1F3FD": 2,
  "1F3FE": 3,
  "1F3FF": 4,
} as const;
export type StandardEmojiTone = "default" | keyof typeof toneSlot;
type StandardEmojiCategory = keyof typeof picker.categories;
type StandardEmojiGroup = {
  readonly id: StandardEmojiCategory;
  readonly emojis: readonly PickerEmoji[];
};
let groups: readonly StandardEmojiGroup[] | undefined;

export function standardEmojiCategories() {
  if (groups) return groups;
  const ids = Object.keys(picker.categories) as StandardEmojiCategory[];
  groups = ids.map((id) => ({
    id,
    emojis: picker.categories[id].flatMap(([start, end]) =>
      directory.rows
        .slice(start, end)
        .map(([glyph, primaryName]) => ({ primaryName, glyph })),
    ),
  }));
  return groups;
}

export function standardEmojiForTone(
  baseName: string,
  tone: StandardEmojiTone,
) {
  const base = findStandardEmoji(baseName);
  if (!base || tone === "default") return base;
  const variants: Readonly<Record<string, readonly (number | null)[]>> =
    picker.variants;
  const index = Object.hasOwn(variants, base.primaryName)
    ? variants[base.primaryName][toneSlot[tone]]
    : null;
  return index == null ? base : findStandardEmoji(directory.rows[index][1]);
}
