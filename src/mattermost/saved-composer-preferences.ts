import type { Preference } from "../../vendor/mattermost/index.js";
import { projectEmojiTone } from "./account-emoji-tone.ts";
import {
  type FormattingBarContext,
  projectFormattingBarHidden,
} from "./account-formatting-bar.ts";
import {
  projectRecentSchedule,
  type RecentSchedulePreference,
} from "./account-recent-schedule.ts";
import type { StandardEmojiTone } from "./standard-emoji-picker.ts";

export type SavedComposerPreferences = {
  formattingBarHidden: Record<FormattingBarContext, boolean | null>;
  // Missing until observed. Null is an unrecognized value in a complete response.
  emojiTone?: StandardEmojiTone | null;
  recentSchedule?: RecentSchedulePreference;
};

export function projectComposerPreferences(rows: readonly Preference[]) {
  return {
    formattingBarHidden: projectFormattingBarHidden(rows),
    emojiTone: projectEmojiTone(rows),
    recentSchedule: projectRecentSchedule(rows),
  };
}

export type ComposerPreferenceChange =
  | { kind: "formattingBar"; context: FormattingBarContext; hidden: boolean }
  | { kind: "emojiTone"; tone: StandardEmojiTone }
  | { kind: "recentSchedule"; choice: RecentSchedulePreference };

export class ComposerPreferenceBusyError extends Error {
  constructor() {
    super("This composer preference is already being changed.");
    this.name = "ComposerPreferenceBusyError";
  }
}
