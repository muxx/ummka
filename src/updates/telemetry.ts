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

export function setUpdateStatistics(enabled: boolean) {
  if (enabled) localStorage.removeItem(storageKey);
  else localStorage.setItem(storageKey, "off");
}

export async function captureUpdateCheck(mode: UpdateCheckMode) {
  const token = import.meta.env.UMMKA_POSTHOG_PROJECT_TOKEN;
  if (!token) return;
  let distinctId = localStorage.getItem(storageKey);
  if (distinctId === "off") return;
  if (!distinctId) {
    distinctId = crypto.randomUUID();
    localStorage.setItem(storageKey, distinctId);
  }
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
