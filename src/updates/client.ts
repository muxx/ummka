import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { isAndroid } from "../build-platform";

export type Offer = {
  version: string;
  downloaded: boolean;
  readOnlyVolume?: boolean;
};
export async function checkUpdate(): Promise<Offer | null> {
  if (!isAndroid) return invoke("check_app_update");
  const result = await invoke<Offer | Record<string, never>>(
    "plugin:app-updates|check",
  );
  return result.version
    ? { version: result.version, downloaded: result.downloaded }
    : null;
}
export function downloadUpdate(version: string) {
  return invoke(
    isAndroid ? "plugin:app-updates|download" : "download_app_update",
    { version },
  );
}
export async function installUpdate(version: string) {
  if (!isAndroid) {
    await invoke("install_app_update", { version });
    return "restarting" as const;
  }
  const { status } = await invoke<{
    status: "permission" | "installer" | "missingDownload";
  }>("plugin:app-updates|install", { version });
  return status;
}
export function openInstallSettings() {
  return invoke<{ allowed: boolean }>("plugin:app-updates|open_settings");
}
export async function nativeUpdateMenu(russian: boolean, open: () => void) {
  const remove = await listen("ummka-check-updates", open);
  try {
    await invoke("enable_update_menu", { russian });
    return remove;
  } catch (error) {
    remove();
    throw error;
  }
}
