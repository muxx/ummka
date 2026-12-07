import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { DesktopNotificationPlatform } from "./desktop-notifications.ts";

import { getCurrentAccountId } from "./native-rest.ts";

export const macNotificationCenter: DesktopNotificationPlatform = {
  authorize: () => invoke("authorize_mac_notifications"),
  badgesEnabled: () => invoke("mac_badges_enabled"),
  setBadgeLabel: (label) => getCurrentWindow().setBadgeLabel(label),
  currentAccountId: (server) => getCurrentAccountId(server),
  hasOtherLogin: (rid) =>
    invoke<boolean>("mac_has_other_login", { rid }).catch((error: unknown) => {
      if (error === "credential_storage_unavailable") return true;
      throw error;
    }),
  // Without a confirmed Focus status the system banner owns the sound.
  canPlayAudio: () =>
    invoke<boolean>("mac_can_play_notification_audio").catch(() => false),
  post: (rid, notice) => invoke("post_mac_notification", { rid, notice }),
  clear: (server, user, filter) =>
    invoke("clear_mac_notifications", { filter: { server, user, ...filter } }),
  deliveredPosts: (rid) => invoke("delivered_mac_posts", { rid }),
  deliveredRecipients: () => invoke("delivered_mac_recipients"),
};
