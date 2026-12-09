import { invoke } from "@tauri-apps/api/core";
import { desktopNotificationAccounts } from "./desktop-notification-accounts.ts";
import type { DesktopNotificationPlatform } from "./desktop-notifications.ts";

export const linuxNotificationCenter: DesktopNotificationPlatform = {
  ...desktopNotificationAccounts,
  authorize: () => invoke("linux_notifications_available"),
  // The desktop notification service owns sound and Do Not Disturb.
  canPlayAudio: async () => false,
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
