import { afterEach, expect, test, vi } from "vitest";
import { version } from "../../package.json";
import {
  captureUpdateCheck,
  setUpdateStatistics,
  sharesUpdateStatistics,
} from "./telemetry";

const build = vi.hoisted(() => ({ targetPlatform: "darwin" }));
vi.mock("../build-platform", () => build);
afterEach(() => {
  build.targetPlatform = "darwin";
  localStorage.clear();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

test.each(["automatic", "manual"] as const)(
  "sends one %s check to the US project",
  async (mode) => {
    vi.stubEnv("UMMKA_POSTHOG_PROJECT_TOKEN", "test-token");
    const post = vi.fn<typeof fetch>().mockResolvedValue(new Response());
    vi.stubGlobal("fetch", post);
    await captureUpdateCheck(mode);
    expect(post).toHaveBeenCalledOnce();
    const [url, options] = post.mock.calls[0];
    expect(url).toBe("https://us.i.posthog.com/i/v0/e/");
    expect(options).toMatchObject({
      method: "POST",
      credentials: "omit",
      referrerPolicy: "no-referrer",
      redirect: "error",
    });
    expect(JSON.parse(String(options?.body))).toEqual({
      api_key: "test-token",
      event: "update_check_started",
      distinct_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      properties: {
        app_version: version,
        platform: "macos",
        mode,
        $geoip_disable: true,
        $process_person_profile: false,
      },
    });
  },
);

test("keeps an installation ID across checks and forgets it on opt-out", async () => {
  vi.stubEnv("UMMKA_POSTHOG_PROJECT_TOKEN", "test-token");
  const post = vi.fn<typeof fetch>().mockResolvedValue(new Response());
  vi.stubGlobal("fetch", post);
  const id = (n: number) =>
    JSON.parse(String(post.mock.calls[n][1]?.body)).distinct_id;
  await captureUpdateCheck("automatic");
  await captureUpdateCheck("manual");
  expect(id(0)).toEqual(id(1));
  setUpdateStatistics(false);
  expect(sharesUpdateStatistics()).toBe(false);
  await captureUpdateCheck("automatic");
  expect(post).toHaveBeenCalledTimes(2);
  setUpdateStatistics(true);
  await captureUpdateCheck("automatic");
  expect(id(2)).not.toEqual(id(0));
});

test("development builds create no identifier or event", async () => {
  vi.stubEnv("UMMKA_POSTHOG_PROJECT_TOKEN", "");
  const post = vi.fn();
  vi.stubGlobal("fetch", post);
  await captureUpdateCheck("automatic");
  expect(localStorage.length).toBe(0);
  expect(post).not.toHaveBeenCalled();
});

test.each(["linux", "windows", "android", "ios"])(
  "reports the Tauri target %s",
  async (platform) => {
    build.targetPlatform = platform;
    vi.stubEnv("UMMKA_POSTHOG_PROJECT_TOKEN", "test-token");
    const post = vi.fn<typeof fetch>().mockResolvedValue(new Response());
    vi.stubGlobal("fetch", post);
    await captureUpdateCheck("automatic");
    const payload = JSON.parse(String(post.mock.calls[0][1]?.body));
    expect(payload.properties.platform).toBe(platform);
  },
);
