import type { Configuration } from "../../vendor/mattermost/index.js";
import { isMattermostId } from "./model-fields.ts";
import { writeOwnPreferences } from "./preference-write.ts";

import type { SidebarPreferences } from "./workspace-preferences.ts";

export type AccountDisplaySetting =
  | {
      kind:
        | "clock"
        | "quickReactions"
        | "collapsePreviews"
        | "linkPreviews"
        | "postPresence"
        | "clickToReply"
        | "renderEmoticons";
      value: boolean;
    }
  | {
      kind: "nameFormat";
      value: "username" | "nickname_full_name" | "full_name";
    }
  | { kind: "send"; value: "enter" | "mod" | "code" };

function composerKeys(value: "enter" | "mod" | "code") {
  return {
    sendOnCtrlEnter: value === "mod",
    codeBlockOnCtrlEnter: value !== "enter",
  };
}

const displayFields = {
  clock: "useMilitaryTime",
  quickReactions: "oneClickReactionsEnabled",
  collapsePreviews: "collapsePreviews",
  linkPreviews: "linkPreviews",
  postPresence: "showPostPresence",
  clickToReply: "clickToReply",
  renderEmoticons: "renderEmoticons",
} as const;

export function matchesAccountDisplaySetting(
  current: SidebarPreferences,
  setting: AccountDisplaySetting,
) {
  if (setting.kind === "send") {
    const keys = current.composerKeys;
    if (!keys) return undefined;
    const mode = keys.sendOnCtrlEnter
      ? "mod"
      : keys.codeBlockOnCtrlEnter
        ? "code"
        : "enter";
    return mode === setting.value;
  }
  if (setting.kind === "nameFormat")
    return current.nameFormat === setting.value;
  if (!current.display) return undefined;
  const value =
    current.display[displayFields[setting.kind]] ??
    (setting.kind === "linkPreviews" ||
      setting.kind === "postPresence" ||
      setting.kind === "clickToReply" ||
      setting.kind === "renderEmoticons");
  return value === setting.value;
}

export function previewAccountDisplaySetting(
  current: SidebarPreferences,
  setting: AccountDisplaySetting,
): SidebarPreferences {
  if (setting.kind === "send")
    return { ...current, composerKeys: composerKeys(setting.value) };
  if (setting.kind === "nameFormat")
    return { ...current, nameFormat: setting.value };
  if (!current.display) return current;
  return {
    ...current,
    display: {
      ...current.display,
      [displayFields[setting.kind]]: setting.value,
    },
  };
}

const displayKeys = {
  clock: "use_military_time",
  quickReactions: "one_click_reactions_enabled",
  collapsePreviews: "collapse_previews",
  linkPreviews: "link_previews",
  postPresence: "availability_status_on_posts",
  clickToReply: "click_to_reply",
  renderEmoticons: "render_emoticons_as_emoji",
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
    const keys = composerKeys(setting.value);
    return writeOwnPreferences(
      config,
      [
        preference(
          "advanced_settings",
          "send_on_ctrl_enter",
          keys.sendOnCtrlEnter,
        ),
        preference(
          "advanced_settings",
          "code_block_ctrl_enter",
          keys.codeBlockOnCtrlEnter,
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
