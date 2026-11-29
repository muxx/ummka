import { isMattermostEmojiName, isMattermostId } from "./model-fields.ts";

export type RecentEmoji =
  | { kind: "standard"; name: string }
  | { kind: "custom"; id: string; name: string };

export async function canonicalRecentEmoji(
  choice: RecentEmoji,
): Promise<RecentEmoji> {
  if (choice?.kind === "standard" && typeof choice.name === "string") {
    const { findStandardEmoji } = await import("./standard-emoji.ts");
    const entry = findStandardEmoji(choice.name);
    if (entry) return { kind: "standard", name: entry.primaryName };
  }
  if (
    choice?.kind === "custom" &&
    isMattermostId(choice.id) &&
    isMattermostEmojiName(choice.name)
  ) {
    return { kind: "custom", id: choice.id, name: choice.name };
  }
  throw new TypeError("Invalid Mattermost recent emoji.");
}
