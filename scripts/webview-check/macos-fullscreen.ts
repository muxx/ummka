import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);

export const fullscreenPointerSteps = [
  "fullscreen-pointer-start",
  "fullscreen-pointer-reveal",
  "fullscreen-pointer-hide",
  "fullscreen-pointer-restore",
] as const;
type FullscreenPointerStep = (typeof fullscreenPointerSteps)[number];

export type FullscreenPointer = (step: FullscreenPointerStep) => Promise<void>;

export async function prepareFullscreenPointer(directory: string) {
  const tool = join(directory, "fullscreen-pointer");
  await exec("xcrun", [
    "clang",
    "-Wall",
    "-Wextra",
    "-Werror",
    "-fobjc-arc",
    "-framework",
    "AppKit",
    "-framework",
    "CoreGraphics",
    "scripts/webview-check/macos-fullscreen-pointer.m",
    "-o",
    tool,
  ]);
  return (pid: number) => {
    let original: string[] | undefined;
    let expected: FullscreenPointerStep = "fullscreen-pointer-start";
    let cycles = 0;
    async function move(action: string, coordinates: string[] = []) {
      const { stdout } = await exec(
        tool,
        [String(pid), action, ...coordinates],
        { timeout: 3000 },
      );
      return stdout.trim();
    }
    async function pointer(step: FullscreenPointerStep) {
      if (step === "fullscreen-pointer-restore") {
        assert(original, "No captured fullscreen pointer position");
        await move("restore", original);
        original = undefined;
        return;
      }
      assert.equal(step, expected);
      switch (step) {
        case "fullscreen-pointer-start":
          original = (await move("start")).split(" ");
          assert(
            original.length === 2 &&
              original.every((value) => Number.isFinite(Number(value))),
          );
          expected = "fullscreen-pointer-reveal";
          break;
        case "fullscreen-pointer-reveal":
          await move("reveal");
          expected = "fullscreen-pointer-hide";
          break;
        case "fullscreen-pointer-hide":
          await move("hide");
          if (++cycles === 2) expected = "fullscreen-pointer-restore";
          else expected = "fullscreen-pointer-reveal";
          break;
      }
    }
    return {
      pointer,
      verify() {
        assert.equal(
          cycles,
          2,
          "Missing a physical fullscreen reveal/hide cycle",
        );
        assert.equal(
          original,
          undefined,
          "The fullscreen pointer was not restored",
        );
      },
    };
  };
}
