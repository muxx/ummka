import { invoke } from "@tauri-apps/api/core";
import { desktopNotificationAccounts } from "./desktop-notification-accounts.ts";
import type { DesktopNotificationPlatform } from "./desktop-notifications.ts";

export const linuxNotificationCenter: DesktopNotificationPlatform = {
  availability: "perDelivery",
  titleSource: "address",
  ...desktopNotificationAccounts,
  authorize: () => invoke("linux_notifications_available"),
  canPlayAudio: () => invoke<boolean>("linux_notification_audio_allowed"),
  badgesEnabled: async () => false,
  setBadgeLabel: async () => {},
  post: (rid, notice) => invoke("post_linux_notification", { rid, notice }),
  clear: (server, user, filter) =>
    invoke("clear_linux_notifications", {
      filter: { server, user, ...filter },
    }),
  deliveredPosts: (rid) => invoke("delivered_linux_posts", { rid }),
  deliveredRecipients: () => invoke("delivered_linux_recipients"),
};
