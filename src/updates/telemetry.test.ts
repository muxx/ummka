import { invoke } from "@tauri-apps/api/core";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { version } from "../../package.json";
import { checkUpdate } from "./client";
import {
  captureUpdateCheck,
  setUpdateStatistics,
  sharesUpdateStatistics,
} from "./telemetry";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
beforeEach(() => {
  let id: string | null = null;
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command !== "update_statistics_identity")
      throw Error("Unexpected native command");
    if (args && "action" in args && args.action === "forget") id = null;
    else id ??= crypto.randomUUID();
    return id;
  });
});
const build = vi.hoisted(() => ({
  targetPlatform: "darwin",
  isAndroid: false,
}));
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
  await setUpdateStatistics(false);
  expect(sharesUpdateStatistics()).toBe(false);
  await captureUpdateCheck("automatic");
  expect(post).toHaveBeenCalledTimes(2);
  await setUpdateStatistics(true);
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

test("opt-out waits for a pending native write and removes the UUID before completing", async () => {
  vi.stubEnv("UMMKA_POSTHOG_PROJECT_TOKEN", "test-token");
  const post = vi.fn();
  vi.stubGlobal("fetch", post);
  let storedId: string | null = null;
  let finishWrite!: () => void;
  vi.mocked(invoke).mockImplementation(async (_command, args) => {
    if (args && "action" in args && args.action === "forget") {
      storedId = null;
    } else {
      await new Promise<void>((resolve) => {
        finishWrite = resolve;
      });
      storedId = crypto.randomUUID();
    }
    return storedId;
  });
  const firstCheck = captureUpdateCheck("automatic");
  await vi.waitFor(() => expect(finishWrite).toBeTypeOf("function"));
  const disable = setUpdateStatistics(false);
  const secondCheck = captureUpdateCheck("manual");
  finishWrite();
  await Promise.all([firstCheck, disable, secondCheck]);
  expect(storedId).toBeNull();
  expect(sharesUpdateStatistics()).toBe(false);
  expect(post).not.toHaveBeenCalled();
});

test("a failed preference write keeps the installation identity for subsequent checks", async () => {
  vi.stubEnv("UMMKA_POSTHOG_PROJECT_TOKEN", "test-token");
  const post = vi.fn<typeof fetch>().mockResolvedValue(new Response());
  vi.stubGlobal("fetch", post);
  await captureUpdateCheck("automatic");
  const write = vi
    .spyOn(Storage.prototype, "setItem")
    .mockImplementation(() => {
      throw new DOMException("Storage full", "QuotaExceededError");
    });
  try {
    await expect(setUpdateStatistics(false)).rejects.toMatchObject({
      name: "QuotaExceededError",
    });
    expect(sharesUpdateStatistics()).toBe(true);
    await captureUpdateCheck("manual");
    const ids = post.mock.calls.map(
      ([, options]) => JSON.parse(String(options?.body)).distinct_id,
    );
    expect(ids).toHaveLength(2);
    expect(ids[1]).toBe(ids[0]);
  } finally {
    write.mockRestore();
  }
});

test("the first check after an interrupted opt-out deletes the remaining UUID and still checks for updates", async () => {
  vi.stubEnv("UMMKA_POSTHOG_PROJECT_TOKEN", "test-token");
  localStorage.setItem("ummka.update-statistics", "off");
  let storedId: string | null = crypto.randomUUID();
  const post = vi.fn();
  vi.stubGlobal("fetch", post);
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "check_app_update")
      return { version: "1.2.3", downloaded: false };
    if (
      command === "update_statistics_identity" &&
      args &&
      "action" in args &&
      args.action === "forget"
    ) {
      storedId = null;
      return;
    }
    throw new Error("Unexpected native command");
  });
  await expect(checkUpdate("automatic")).resolves.toEqual({
    version: "1.2.3",
    downloaded: false,
  });
  await vi.waitFor(() => expect(storedId).toBeNull());
  expect(sharesUpdateStatistics()).toBe(false);
  expect(post).not.toHaveBeenCalled();
});
