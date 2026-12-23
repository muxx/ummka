import { Channel, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { isAndroid, targetPlatform } from "../build-platform";

import { captureUpdateCheck, type UpdateCheckMode } from "./telemetry";

// Opaque handle for this offer, including its source. Legacy hosts omit it.
export type DebOffer = { source: "apt" | "github"; id: string };
export type Offer = {
  deb?: DebOffer;
  cached?: boolean;
  appImage?: boolean;
  version: string;
  downloaded: boolean;
  readOnlyVolume?: boolean;
};
export async function checkUpdate(
  mode: UpdateCheckMode,
  github = false,
): Promise<Offer | null> {
  // Statistics must never delay the updater, including when storage is unavailable.
  void captureUpdateCheck(mode).catch(() => {});
  if (!isAndroid)
    return github
      ? invoke("check_app_update", { github })
      : invoke("check_app_update");
  const result = await invoke<Offer | Record<string, never>>(
    "plugin:app-updates|check",
  );
  return result.version
    ? { version: result.version, downloaded: result.downloaded }
    : null;
}
export function downloadUpdate(version: string, deb?: DebOffer) {
  return invoke(
    isAndroid ? "plugin:app-updates|download" : "download_app_update",
    deb ? { version, deb } : { version },
  );
}
export function debInstallerBusy() {
  return invoke<boolean | null>("deb_installer_busy");
}
export function installedUpdate() {
  return invoke<string | null>("installed_app_update");
}
export function restartUpdate(version: string) {
  return invoke<void>("restart_app_update", { version });
}
export type AptStage = "checking" | "downloading" | "installing" | "verifying";

export async function installUpdate(
  version: string,
  deb?: DebOffer,
  report?: (stage: AptStage) => void,
  github = false,
) {
  if (targetPlatform === "linux" && deb?.source === "apt") {
    const progress = new Channel<AptStage>(report);
    try {
      await invoke("install_app_update", {
        version,
        deb,
        progress,
        ...(github ? { github } : {}),
      });
    } catch (error) {
      // APT finished. Let the usual installed-version check confirm the result.
      if (error !== "deb-confirm-install") throw error;
    } finally {
      // A late message must not replace the result or a later attempt.
      progress.onmessage = () => {};
    }
    return "installer" as const;
  }
  if (!isAndroid) {
    await invoke("install_app_update", deb ? { version, deb } : { version });
    return targetPlatform === "linux"
      ? ("installer" as const)
      : ("restarting" as const);
  }
  const { status } = await invoke<{
    status: "permission" | "installer" | "missingDownload";
  }>("plugin:app-updates|install", { version });
  return status;
}
export function openInstallSettings() {
  return invoke<{ allowed: boolean }>("plugin:app-updates|open_settings");
}
export function nativeUpdateMenu(russian: boolean, open: () => void) {
  let active = true;
  const subscription = listen("ummka-check-updates", () => {
    if (active) open();
  });
  const show = (visible: boolean) =>
    invoke("set_update_menu", { russian, visible });
  void subscription
    .then(() => {
      if (active) return show(true);
    })
    .catch(console.error);
  return () => {
    active = false;
    void show(false).catch(console.error);
    void subscription.then(
      (remove) => remove(),
      () => {},
    );
  };
}
