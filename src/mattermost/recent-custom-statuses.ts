import type { Preference } from "../../vendor/mattermost/index.js";
import { isStatusEmojiName } from "./custom-user-status.ts";
import { type StatusDuration, statusDurations } from "./own-custom-status.ts";

export type StatusSuggestion = {
  emoji: string;
  text: string;
  duration: StatusDuration;
};
export function recentCustomStatuses(
  preferences: readonly Preference[],
): StatusSuggestion[] {
  const value = preferences.find(
    (row) =>
      row.category === "custom_status" && row.name === "recent_custom_statuses",
  )?.value;
  if (!value) return [];
  const rows: unknown = JSON.parse(value);
  if (!Array.isArray(rows)) throw TypeError("Invalid recent custom statuses.");
  return rows.slice(0, 5).flatMap((row) => {
    if (
      !row ||
      typeof row.text !== "string" ||
      (row.emoji !== "" && !isStatusEmojiName(row.emoji)) ||
      !statusDurations.some((value) => value === (row.duration ?? ""))
    )
      throw TypeError("Invalid recent custom status.");
    if (!row.emoji && !row.text.trim()) return [];
    return {
      emoji: row.emoji || "speech_balloon",
      text: row.text,
      duration: row.duration ?? "",
    };
  });
}
