import type {
  Configuration,
  Preference,
} from "../../vendor/mattermost/index.js";
import { isMattermostId } from "./model-fields.ts";
import { writeOwnPreferences } from "./preference-write.ts";

const category = "advanced_text_editor";

export type FormattingBarContext = "post" | "comment" | "edit";

function isFormattingBarContext(name: unknown): name is FormattingBarContext {
  return name === "post" || name === "comment" || name === "edit";
}

export function projectFormattingBarHidden(rows: readonly Preference[]) {
  const hidden = { post: false, comment: false, edit: false };
  for (const row of rows) {
    if (row.category === category && isFormattingBarContext(row.name)) {
      // Match getBool in both supported WebApp releases.
      hidden[row.name] = row.value !== "false";
    }
  }
  return hidden;
}

export async function updateFormattingBarPreference(
  config: Configuration,
  userId: string,
  context: FormattingBarContext,
  hidden: boolean,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  if (!isMattermostId(userId))
    throw new TypeError("Invalid Mattermost account.");
  if (!isFormattingBarContext(context) || typeof hidden !== "boolean")
    throw new TypeError("Invalid Mattermost formatting bar preference.");
  return writeOwnPreferences(
    config,
    [{ userId, category, name: context, value: String(hidden) }],
    signal,
  );
}
