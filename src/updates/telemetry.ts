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
// A completed opt-out must delete even an identity that was being created.
let identityQueue = Promise.resolve();
function withIdentity<T>(operation: () => Promise<T>) {
  const result = identityQueue.then(operation);
  identityQueue = result.then(
    () => {},
    () => {},
  );
  return result;
}

function forgetIdentity() {
  return invoke("update_statistics_identity", { action: "forget" });
}

export function setUpdateStatistics(enabled: boolean) {
  preferenceRevision++;
  return withIdentity(async () => {
    if ((localStorage.getItem(storageKey) !== "off") === enabled) return;
    if (enabled) {
      // Finish any deletion interrupted by closing the app during opt-out.
      await forgetIdentity();
      localStorage.removeItem(storageKey);
      return;
    }
    localStorage.setItem(storageKey, "off");
    try {
      await forgetIdentity();
    } catch (error) {
      localStorage.removeItem(storageKey);
      throw error;
    }
  });
}

export async function captureUpdateCheck(mode: UpdateCheckMode) {
  const token = import.meta.env.UMMKA_POSTHOG_PROJECT_TOKEN;
  if (!token) return;
  const revision = preferenceRevision;
  const distinctId = await withIdentity(async () => {
    if (revision !== preferenceRevision) return;
    if (localStorage.getItem(storageKey) === "off") {
      // The app may have exited after persisting opt-out but before deleting the UUID.
      await forgetIdentity();
      return;
    }
    return invoke<string>("update_statistics_identity", {
      action: "get_or_create",
    });
  });
  if (
    !distinctId ||
    revision !== preferenceRevision ||
    !sharesUpdateStatistics()
  )
    return;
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
