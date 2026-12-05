import assert from "node:assert/strict";
import { test } from "node:test";
import { androidMediaPickerStep } from "../webview-check/fixture-step.ts";
import { driveAndroidMedia } from "./android-document-picker.ts";
import {
  mediaControlTimeout,
  mediaDriverTimeout,
  mediaFocusTimeout,
  mediaSelectionTimeout,
} from "./android-media-timing.ts";

test("Android media selection can exceed 30 seconds and a stalled picker reports its name", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { __TAURI_INTERNALS__: { invoke: async () => {} } },
  });
  t.after(() => Reflect.deleteProperty(globalThis, "window"));
  let elapsed = 0;
  // The guest wall clock leads the host. Native deadlines use only the host monotonic sample.
  t.mock.method(Date, "now", () => 1_800_000_000_000 + elapsed + 10_000);
  t.mock.method(performance, "now", () => elapsed);
  function advance(ms: number) {
    elapsed += ms;
    t.mock.timers.tick(ms);
  }
  let taps = 0;
  let dumps = 0;
  const adb = {
    async within(remaining: number, ...args: string[]) {
      const globalRemaining = mediaDriverTimeout - elapsed;
      const cap =
        args[0] === "exec-out" ||
        args.includes("instrument") ||
        args.includes("/proc/uptime")
          ? mediaControlTimeout
          : args[1] === "dumpsys"
            ? mediaFocusTimeout
            : mediaDriverTimeout;
      assert.equal(remaining, Math.min(cap, globalRemaining));
      if (args.includes("/proc/uptime")) {
        return `${(300_000 + elapsed) / 1000} 0.00`;
      }
      if (args.includes("instrument")) {
        assert.equal(args[args.indexOf("x") + 1], "14");
        assert.equal(
          Number(args[args.indexOf("cutoff") + 1]),
          300_000 + elapsed + remaining,
        );
        assert.equal(taps, 2);
        // The helper observes the event on device. By the time ADB returns, the notice is gone.
        taps++;
        advance(9_000);
        return "INSTRUMENTATION_RESULT: galleryLimit=observed\nINSTRUMENTATION_CODE: -1";
      }
      if (args[1] === "am") {
        advance(4_000);
        return "";
      }
      if (args[2] === "keyevent") {
        advance(3_000);
        return "";
      }
      if (args[1] === "dumpsys") {
        advance(8_000);
        return (
          "mCurrentFocus=" + (taps === 4 ? "fixture/Main" : "providers.media")
        );
      }
      if (args[0] === "exec-out") {
        dumps++;
        advance(dumps === 4 ? 12_000 : 15_000);
        const node = (attr: string, x: number) =>
          `<node package="com.android.providers.media" ${attr} bounds="[${x},0][${x + 8},8]"/>`;
        const nodes = [
          node(`content-desc="Photo taken first" selected="${taps > 0}"`, 0),
          node('content-desc="Photo taken third" selected="false"', 10),
          node(`content-desc="Video taken" selected="${taps > 1}"`, 20),
          node('resource-id="picker:id/button_add" text="Add (2)"', 40),
        ];
        if (taps >= 2) [nodes[0], nodes[1]] = [nodes[1], nodes[0]];
        return nodes.join("");
      }
      assert.deepEqual(args.slice(0, 3), ["shell", "input", "tap"]);
      assert.equal(args[3], ["4", "24", "14", "44"][taps]);
      if (taps === 3) assert.equal(dumps, 4);
      taps++;
      advance(6_000);
      return "";
    },
  };
  await androidMediaPickerStep(
    "gallery",
    "selection",
    performance.now(),
    (expiresAt) => {
      advance(10_000);
      return driveAndroidMedia(adb, "fixture", "gallery", true, expiresAt);
    },
  );
  assert.equal(taps, 4);
  assert.equal(elapsed, 117_000);

  let commands = 0;
  await assert.rejects(
    driveAndroidMedia(
      {
        async within(remaining: number) {
          commands++;
          advance(remaining);
          return "";
        },
      },
      "fixture",
      "gallery",
      true,
      performance.now() + mediaSelectionTimeout,
    ),
    /Android gallery picker deadline expired/u,
  );
  assert.equal(commands, 1);
  const hostSample = performance.now();
  await assert.rejects(
    androidMediaPickerStep(
      "gallery",
      "selection",
      hostSample,
      async (expiresAt) => {
        // The guest is ahead and the host receives the delayed request after its input cutoff.
        advance(mediaDriverTimeout + 1);
        await driveAndroidMedia(
          {
            within: async () => assert.fail("Expired picker sent native input"),
          },
          "fixture",
          "gallery",
          true,
          expiresAt,
        );
      },
    ),
    /Android gallery picker deadline expired/u,
  );
  for (const media of ["gallery", "camera"] as const) {
    const result = new Promise<string>((resolve) =>
      setTimeout(() => resolve(media), 35_000),
    );
    const selected = androidMediaPickerStep(
      media,
      "selection",
      performance.now(),
      () => result,
    );
    t.mock.timers.tick(35_000);
    assert.equal(await selected, media);
    const failed = assert.rejects(
      androidMediaPickerStep(
        media,
        "selection",
        performance.now(),
        () => new Promise<never>(() => {}),
      ),
      {
        message: `android-${media}-selection: Fixture timed out waiting for android-${media}-selection`,
      },
    );
    t.mock.timers.tick(mediaSelectionTimeout);
    await failed;
  }
});

test("a stalled focus or UI read identifies the picker state and enforces its local deadline", async (t) => {
  let now = 0;
  t.mock.method(performance, "now", () => now);
  for (const stage of ["focus", "photo", "capacity"] as const) {
    let taps = 0;

    const run = driveAndroidMedia(
      {
        async within(ms: number, ...args: string[]) {
          if (args[1] === "dumpsys" && stage !== "focus")
            return "mCurrentFocus=providers.media";
          if (args.includes("/proc/uptime")) return "300.00 0.00";
          if (args.includes("instrument")) {
            taps++;
            return "INSTRUMENTATION_RESULT: galleryLimit=missing\nINSTRUMENTATION_CODE: 0";
          }
          if (args[2] === "tap") {
            taps++;
            return "";
          }
          if (args[0] === "exec-out" && stage === "capacity") {
            // The picker remains actionable even if the third tap was ignored.

            return [
              '<node package="providers.media" content-desc="Photo taken" selected="true" bounds="[0,0][8,8]"/>',
              '<node package="providers.media" content-desc="Photo taken" selected="false" bounds="[10,0][18,8]"/>',
              '<node package="providers.media" content-desc="Video taken" selected="true" bounds="[20,0][28,8]"/>',
              '<node package="providers.media" resource-id="picker:id/button_add" text="Add (2)" bounds="[40,0][48,8]"/>',
            ].join("");
          }
          if (args[0] === "exec-out" || args[1] === "dumpsys") {
            assert.equal(
              ms,
              stage === "focus" ? mediaFocusTimeout : mediaControlTimeout,
            );
            now += ms;
            throw Error("adb timed out");
          }
          return "";
        },
      },
      "fixture",
      "gallery",
      true,
      performance.now() + mediaSelectionTimeout,
    );
    const reason =
      stage === "focus"
        ? /gallery focus on providers.media: Error: adb timed out/u
        : stage === "photo"
          ? /seeded gallery photo: Error: adb timed out/u
          : /capacity notice after the third gallery tap/u;
    await assert.rejects(run, reason);
    assert.equal(taps, stage === "capacity" ? 3 : 0);
  }
});
