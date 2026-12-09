import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { desktopNotificationAccounts } from "./desktop-notification-accounts.ts";
import type { DesktopNotificationPlatform } from "./desktop-notifications.ts";

export const macNotificationCenter: DesktopNotificationPlatform = {
  availability: "untilFocus",
  titleSource: "siteName",
  authorize: () => invoke("authorize_mac_notifications"),
  badgesEnabled: () => invoke("mac_badges_enabled"),
  setBadgeLabel: (label) => getCurrentWindow().setBadgeLabel(label),
  ...desktopNotificationAccounts,
  // Without a confirmed Focus status the system banner owns the sound.
  canPlayAudio: () =>
    invoke<boolean>("mac_can_play_notification_audio").catch(() => false),
  post: (rid, notice) => invoke("post_mac_notification", { rid, notice }),
  clear: (server, user, filter) =>
    invoke("clear_mac_notifications", { filter: { server, user, ...filter } }),
  deliveredPosts: (rid) => invoke("delivered_mac_posts", { rid }),
  deliveredRecipients: () => invoke("delivered_mac_recipients"),
};
