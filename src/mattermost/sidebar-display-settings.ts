import type { Configuration } from "../../vendor/mattermost/index.js";
import { isMattermostId } from "./model-fields.ts";
import { writeOwnPreferences } from "./preference-write.ts";

export const conversationLimits = [10, 15, 20, 40] as const;

export type SidebarDisplaySetting =
  | { kind: "conversationLimit"; value: (typeof conversationLimits)[number] }
  | { kind: "separateUnreads"; value: boolean };

export async function updateSidebarDisplaySetting(
  config: Configuration,
  userId: string,
  setting: SidebarDisplaySetting,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  if (!isMattermostId(userId))
    throw new TypeError("Invalid Mattermost account.");

  const { kind, value } = setting ?? {};
  let name: string;
  if (kind === "conversationLimit" && conversationLimits.includes(value))
    name = "limit_visible_dms_gms";
  else if (kind === "separateUnreads" && typeof value === "boolean")
    name = "show_unread_section";
  else throw new TypeError("Invalid Mattermost sidebar display setting.");

  return writeOwnPreferences(
    config,
    [{ userId, category: "sidebar_settings", name, value: String(value) }],
    signal,
  );
}
