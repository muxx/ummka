import type { Configuration } from "../../vendor/mattermost/index.js";
import { isMattermostId } from "./model-fields.ts";
import { writeOwnPreferences } from "./preference-write.ts";

export type AccountDisplaySetting =
  | {
      kind: "clock" | "quickReactions" | "collapsePreviews" | "linkPreviews";
      value: boolean;
    }
  | {
      kind: "nameFormat";
      value: "username" | "nickname_full_name" | "full_name";
    }
  | { kind: "send"; value: "enter" | "mod" | "code" };

const displayKeys = {
  clock: "use_military_time",
  quickReactions: "one_click_reactions_enabled",
  collapsePreviews: "collapse_previews",
  linkPreviews: "link_previews",
} as const;

export async function writeAccountDisplaySetting(
  config: Configuration,
  userId: string,
  setting: AccountDisplaySetting,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  if (!isMattermostId(userId)) throw TypeError("Invalid Mattermost account.");
  const preference = (
    category: string,
    name: string,
    value: string | boolean,
  ) => ({ category, name, value: String(value), userId });
  if (
    setting?.kind === "send" &&
    ["enter", "mod", "code"].includes(setting.value)
  ) {
    return writeOwnPreferences(
      config,
      [
        preference(
          "advanced_settings",
          "send_on_ctrl_enter",
          setting.value === "mod",
        ),
        preference(
          "advanced_settings",
          "code_block_ctrl_enter",
          setting.value !== "enter",
        ),
      ],
      signal,
    );
  }
  if (
    setting?.kind === "nameFormat" &&
    ["username", "nickname_full_name", "full_name"].includes(setting.value)
  ) {
    return writeOwnPreferences(
      config,
      [preference("display_settings", "name_format", setting.value)],
      signal,
    );
  }
  if (
    setting &&
    Object.hasOwn(displayKeys, setting.kind) &&
    typeof setting.value === "boolean"
  ) {
    return writeOwnPreferences(
      config,
      [
        preference(
          "display_settings",
          displayKeys[setting.kind as keyof typeof displayKeys],
          setting.value,
        ),
      ],
      signal,
    );
  }
  throw TypeError("Invalid Mattermost display setting.");
}
