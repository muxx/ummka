import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

import {
  mediaControlTimeout,
  mediaDriverTimeout,
  mediaFocusTimeout,
  mediaResponseMargin,
} from "./android-media-timing.ts";

import type { TimedAdb } from "./android-webview.ts";

const documents = /package="[^"]*\.documentsui"/iu;

function nodeCenter(xml: string, matches: (node: string) => boolean) {
  for (const node of xml.match(/<node\b[^>]*>/gu) ?? []) {
    if (!matches(node)) continue;
    const bounds = /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/u.exec(node);
    if (bounds) {
      const [left, top, right, bottom] = bounds.slice(1).map(Number) as [
        number,
        number,
        number,
        number,
      ];
      return [
        String(Math.floor((left + right) / 2)),
        String(Math.floor((top + bottom) / 2)),
      ];
    }
  }
  return null;
}

const camera = /package="com.android.camera2"/u;
const gallery = /package="[^"]*providers\.media[^"]*"/u;

async function waitForPickerState(
  label: string,
  timeout: number,
  read: (remaining: number) => Promise<string>,
  match: (value: string) => boolean,
) {
  const end = performance.now() + timeout;
  for (;;) {
    const remaining = Math.floor(end - performance.now());
    if (remaining <= 0) break;
    let value: string;
    try {
      value = await read(remaining);
    } catch (error) {
      throw Error(`Android picker waiting for ${label}: ${error}`, {
        cause: error,
      });
    }
    if (performance.now() >= end) break;
    if (match(value)) return value;
    await delay(100);
  }
  throw Error(`Android picker timed out waiting for ${label}`);
}

function mediaControls(adb: TimedAdb) {
  const waitUi = (match: (xml: string) => boolean, label: string) =>
    waitForPickerState(
      label,
      mediaControlTimeout,
      (remaining) =>
        adb.within(remaining, "exec-out", "uiautomator", "dump", "/dev/tty"),
      match,
    );
  async function tapSystem(owner: RegExp, target: RegExp, label: string) {
    const matches = (node: string) => owner.test(node) && target.test(node);
    const xml = await waitUi((value) => !!nodeCenter(value, matches), label);
    const at = nodeCenter(xml, matches);
    assert(at);
    await adb("shell", "input", "tap", ...at);
  }
  async function chooseMedia(
    media: "gallery" | "camera",
    multipleDeadline?: number,
  ) {
    if (media === "gallery") {
      await tapSystem(
        gallery,
        /content-desc="Photo taken/iu,
        "seeded gallery photo",
      );
      if (multipleDeadline !== undefined) {
        await tapSystem(
          gallery,
          /content-desc="Video taken/iu,
          "seeded gallery video",
        );
        const selected = (node: string) => node.includes('selected="true"');
        const photo = (node: string) =>
          gallery.test(node) && /content-desc="Photo taken/iu.test(node);
        const video = (node: string) =>
          gallery.test(node) && /content-desc="Video taken/iu.test(node);
        const thirdPhoto = (node: string) => photo(node) && !selected(node);
        const selectedPair = (xml: string) =>
          !!nodeCenter(xml, (node) => photo(node) && selected(node)) &&
          !!nodeCenter(xml, (node) => video(node) && selected(node));
        const xml = await waitUi(
          (value) => selectedPair(value) && !!nodeCenter(value, thirdPhoto),
          "selected photo and video and one more eligible photo",
        );
        const third = nodeCenter(xml, thirdPhoto);
        assert(third);
        // /proc/uptime and Android elapsedRealtime both measure time since boot, including sleep.
        // Subtract the completed clock round trip before handing the input cutoff to the device.
        const end = Math.min(
          multipleDeadline,
          performance.now() + mediaControlTimeout,
        );
        const uptime = await adb.within(
          mediaControlTimeout,
          "shell",
          "cat",
          "/proc/uptime",
        );
        const bootMillis = Number(uptime.trim().split(/\s+/u)[0]) * 1000;
        const remaining = Math.floor(end - performance.now());
        assert(
          Number.isFinite(bootMillis) && bootMillis > 0 && remaining > 0,
          "Expired gallery instrumentation clock",
        );
        const acknowledgment = await adb.within(
          remaining,
          "shell",
          "am",
          "instrument",
          "-w",
          "-e",
          "x",
          third[0],
          "-e",
          "y",
          third[1],
          "-e",
          "cutoff",
          String(Math.floor(bootMillis) + remaining),
          "io.github.muxx.ummka.viewercheck/.GalleryLimitCheck",
        );
        assert.match(
          acknowledgment,
          /^INSTRUMENTATION_RESULT: galleryLimit=observed\r?$/mu,
          "Missing capacity notice after the third gallery tap: " +
            acknowledgment,
        );
        assert.match(acknowledgment, /^INSTRUMENTATION_CODE: -1\r?$/mu);
        const addTwo = (node: string) =>
          gallery.test(node) &&
          node.includes(':id/button_add"') &&
          node.includes('text="Add (2)"');
        const final = await waitUi(
          (value) =>
            selectedPair(value) &&
            !!nodeCenter(value, thirdPhoto) &&
            !value.includes(':id/snackbar_text"') &&
            !!nodeCenter(value, addTwo),
          "two selected media and the Add (2) button after tapping a third item",
        );
        const confirm = nodeCenter(final, addTwo);
        assert(confirm);
        await adb("shell", "input", "tap", ...confirm);
      }
      return;
    }
    await tapSystem(
      camera,
      /:id\/shutter_button"|content-desc="(?:shutter|take photo|capture)"/iu,
      "camera shutter",
    );
    await tapSystem(
      camera,
      /:id\/(review_done|done_button|btn_done)"|content-desc="(?:done|confirm|accept)"/iu,
      "accept full-size photo",
    );
  }
  return { waitUi, chooseMedia };
}

export async function driveAndroidMedia(
  adb: Pick<TimedAdb, "within">,
  app: string,
  media: "gallery" | "camera",
  accept: boolean,
  expiresAt: number,
) {
  const deadline = Math.min(
    performance.now() + mediaDriverTimeout,
    expiresAt - mediaResponseMargin,
  );
  const within = async (limit: number, ...args: string[]) => {
    const remaining = Math.min(limit, Math.floor(deadline - performance.now()));
    assert(remaining > 0, `Android ${media} picker deadline expired`);
    const value = await adb.within(remaining, ...args);
    assert(
      performance.now() < deadline,
      `Android ${media} picker deadline expired`,
    );
    return value;
  };
  const input = Object.assign(
    (...args: string[]) => within(mediaDriverTimeout, ...args),
    { within },
  );
  if (accept && media === "gallery")
    await input(
      "shell",
      "am",
      "broadcast",
      "-n",
      app + "/muxx.ummka.DocumentPickerSignal",
      "-a",
      "ummka.fixture.DOCUMENTS_SEED",
    );
  if (media === "camera")
    await input(
      "shell",
      "pm",
      "grant",
      "com.android.camera2",
      "android.permission.CAMERA",
    );
  async function waitForFocus(owner: string) {
    await waitForPickerState(
      `${media} focus on ${owner}`,
      mediaFocusTimeout,
      (remaining) => input.within(remaining, "shell", "dumpsys", "window"),
      (window) =>
        window
          .split("\n")
          .some(
            (line) => line.includes("mCurrentFocus=") && line.includes(owner),
          ),
    );
  }
  await input("shell", "input", "keyevent", "KEYCODE_ENTER");
  await waitForFocus(
    media === "camera" ? "com.android.camera2" : "providers.media",
  );
  if (accept) await mediaControls(input).chooseMedia(media, deadline);
  else await input("shell", "input", "keyevent", "KEYCODE_BACK");
  await waitForFocus(app);
}

export async function checkDocumentPicker(
  adb: TimedAdb,
  component: string,
  pid: string,
) {
  const signal = (action: string) =>
    adb(
      "shell",
      "am",
      "broadcast",
      "-n",
      `${component}DocumentPickerSignal`,
      "-a",
      `ummka.fixture.DOCUMENTS_${action}`,
    );
  const { waitUi, chooseMedia } = mediaControls(adb);
  async function waitStage(stage: string) {
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      const output = await adb(
        "logcat",
        "-d",
        `--pid=${pid}`,
        "-s",
        "RustStdoutStderr:I",
        "AndroidRuntime:E",
      );
      assert.doesNotMatch(output, /UMMKA_PICKER_STAGE failed|FATAL EXCEPTION/u);
      if (
        output
          .split(/\r?\n/u)
          .some((line) => line.endsWith(`UMMKA_PICKER_STAGE ${stage}`))
      )
        return;
      await delay(100);
    }
    throw Error(`Missing document chooser stage ${stage}`);
  }
  async function tapNode(
    match: (node: string) => boolean,
    label: string,
    hold = false,
  ) {
    const xml = await waitUi(
      (x) => documents.test(x) && !!nodeCenter(x, match),
      label,
    );
    const at = nodeCenter(xml, match);
    assert(at);
    if (hold) await adb("shell", "input", "swipe", ...at, ...at, "750");
    else await adb("shell", "input", "tap", ...at);
  }
  const title = (name: string) => (node: string) =>
    node.includes(`text="${name}"`);
  const returnedToApp = (xml: string) =>
    xml.includes('package="muxx.ummka.httpcheck"') && !documents.test(xml);
  async function openDownloads() {
    const xml = await waitUi((x) => documents.test(x), "DocumentsUI");
    if (nodeCenter(xml, title("ummka-first.txt"))) return;
    await tapNode(
      (node) => node.includes('content-desc="Show roots"'),
      "locations",
    );
    await tapNode(title("Downloads"), "Downloads");
  }
  await signal("SEED");
  await signal("START");
  try {
    await waitStage("one");
    await waitUi((x) => documents.test(x), "the single-file chooser");
    await adb("shell", "wm", "user-rotation", "lock", "1");
    await waitUi(
      (x) => documents.test(x) && x.includes('rotation="1"'),
      "the rotated chooser",
    );
    await openDownloads();
    await tapNode(title("ummka-first.txt"), "first file");
    await waitStage("many");
    await openDownloads();
    await tapNode(title("ummka-first.txt"), "first file", true);
    await tapNode(title("ummka-second.txt"), "second file");
    await tapNode(
      (node) =>
        /resource-id="[^"]*:id\/(action_menu_select|pick_button)"|(?:text|content-desc)="(?:open|select)"/iu.test(
          node,
        ),
      "confirm selection",
    );
    await waitStage("back");
    await waitUi((x) => documents.test(x), "the chooser before Back");
    await adb("shell", "input", "keyevent", "KEYCODE_BACK");
    await waitStage("owner");
    await waitUi(
      (x) => documents.test(x),
      "the chooser before owner cancellation",
    );
    await signal("CANCEL");
    await waitStage("waiting-to-reopen");
    await waitUi(returnedToApp, "return to ummka after owner cancellation");
    await signal("REOPEN");
    await waitStage("reopened");
    await waitUi((x) => documents.test(x), "the reopened chooser");
    await adb("shell", "input", "keyevent", "KEYCODE_BACK");
    // The pinned AOSP camera asks for its own permissions at first launch.
    await adb(
      "shell",
      "pm",
      "grant",
      "com.android.camera2",
      "android.permission.CAMERA",
    );
    await adb("shell", "wm", "user-rotation", "lock", "0");
    for (const [stage, owner] of [
      ["gallery", gallery],
      ["camera", camera],
    ] as const) {
      await waitStage(stage);
      await waitUi((xml) => owner.test(xml), "system " + stage);
      await adb("shell", "input", "keyevent", "KEYCODE_BACK");
    }
    await waitStage("select-photo");
    await chooseMedia("gallery");
    await waitStage("take-photo");
    await chooseMedia("camera");
    await waitStage("select-gallery-pair");
    await chooseMedia("gallery", performance.now() + mediaDriverTimeout);
    await waitStage("checked");
    await waitUi(returnedToApp, "return to ummka after reopening");
    console.log(
      "Android DocumentsUI returned readable documents, survived rotation and closed on Back and owner cancellation. Gallery and camera returned readable image bytes. Gallery returned the photo and video within the two-item limit.",
    );
  } finally {
    await adb("shell", "wm", "user-rotation", "lock", "0");
  }
}
