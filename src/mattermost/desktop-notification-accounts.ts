import { invoke } from "@tauri-apps/api/core";
import type { DesktopNotificationPlatform } from "./desktop-notifications.ts";
import { getCurrentAccountId } from "./native-rest.ts";

export const desktopNotificationAccounts: Pick<
  DesktopNotificationPlatform,
  "hasOtherLogin" | "currentAccountId"
> = {
  currentAccountId: (server) => getCurrentAccountId(server),
  hasOtherLogin: (rid) =>
    invoke<boolean>("desktop_has_other_login", { rid }).catch(
      (error: unknown) => {
        if (error === "credential_storage_unavailable") return true;
        throw error;
      },
    ),
};
