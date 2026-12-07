import { invoke } from "@tauri-apps/api/core";
import { version } from "../../package.json";
import { targetPlatform } from "../build-platform";

const endpoint = "https://us.i.posthog.com/i/v0/e/";
export type UpdateCheckMode = "automatic" | "manual";

const storageKey = "ummka.update-statistics";
export const statisticsConfigured = Boolean(
  import.meta.env.UMMKA_POSTHOG_PROJECT_TOKEN,
);

export function sharesUpdateStatistics() {
  try {
    return localStorage.getItem(storageKey) !== "off";
  } catch {
    return false;
  }
}

let preferenceRevision = 0;
export async function setUpdateStatistics(enabled: boolean) {
  preferenceRevision++;
  localStorage.setItem(storageKey, "off");
  await invoke("update_statistics_identity", { action: "forget" });
  if (enabled) localStorage.removeItem(storageKey);
}

export async function captureUpdateCheck(mode: UpdateCheckMode) {
  const token = import.meta.env.UMMKA_POSTHOG_PROJECT_TOKEN;
  if (!token || !sharesUpdateStatistics()) return;
  const revision = preferenceRevision;
  const distinctId = await invoke<string>("update_statistics_identity", {
    action: "get_or_create",
  });
  if (revision !== preferenceRevision || !sharesUpdateStatistics()) return;
  await fetch(endpoint, {
    method: "POST",
    credentials: "omit",
    referrerPolicy: "no-referrer",
    redirect: "error",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      api_key: token,
      event: "update_check_started",
      distinct_id: distinctId,
      properties: {
        app_version: version,
        platform: targetPlatform === "darwin" ? "macos" : targetPlatform,
        mode,
        $geoip_disable: true,
        $process_person_profile: false,
      },
    }),
  });
}
