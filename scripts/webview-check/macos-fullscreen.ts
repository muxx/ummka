import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile, realpath, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

import {
  macWebviewBundle,
  macWebviewExecutable,
  runningMacFixturePids,
  stopMacFixtureBundle,
} from "./macos-links.ts";

import { checkWebviewFailure } from "./webview-receipt.ts";

const exec = promisify(execFile);

export const fullscreenPointerSteps = [
  "fullscreen-pointer-start",
  "fullscreen-pointer-compact",
  "fullscreen-pointer-park",
  "fullscreen-pointer-reveal",
  "fullscreen-pointer-hide",
  "fullscreen-pointer-restore",
] as const;
type FullscreenPointerStep = (typeof fullscreenPointerSteps)[number];

export type FullscreenPointer = (step: FullscreenPointerStep) => Promise<void>;

export function fullscreenReceipt(output: string) {
  // LaunchServices can still be writing the terminal line.
  const records = output.slice(0, output.lastIndexOf("\n") + 1);
  checkWebviewFailure(records);
  return records
    .split(/\r?\n/u)
    .includes("UMMKA_WEBVIEW_CHECK fullscreen-chrome");
}

export async function waitForCompactFrame(
  read: () => Promise<string | undefined>,
  signal: AbortSignal,
  timeout = 5000,
) {
  const deadline = Date.now() + timeout;
  let frame: string | undefined;
  do {
    signal.throwIfAborted();
    frame = (await read())?.trim();
    if (frame && Number(frame.split(/\s+/u)[2]) === 680) return;
    if (Date.now() >= deadline) break;
    await delay(100, undefined, { signal });
  } while (Date.now() < deadline);
  throw Error(
    `Expected a saved 680 px frame, last preference: ${frame ?? "missing"}`,
  );
}

function xctestPointer(directory: string, pid: number) {
  const run = exec(
    "bash",
    ["scripts/check-macos-xctest.sh", "Pointer", directory],
    {
      timeout: 65_000,
      env: { ...process.env, NSUnbufferedIO: "YES" },
    },
  );
  // The sandboxed UI runner can read fixture files and report through the
  // XCTest log, but cannot create a response file in the fixture directory.
  assert(run.child.stdout);
  const lines = createInterface({ input: run.child.stdout })[
    Symbol.asyncIterator
  ]();
  void run.catch(() => {});
  let step = 0;
  async function move(action: string) {
    const index = step++;
    const request = join(directory, `move-${index}`);
    await writeFile(`${request}.tmp`, JSON.stringify({ pid, action }));
    await rename(`${request}.tmp`, request);
    for (;;) {
      const line = await lines.next();
      if (line.done) {
        await run;
        throw Error(`No XCTest response for ${action}`);
      }
      const ack = /UMMKA_POINTER (\d+) (\S+) (\S+)$/u.exec(line.value);
      if (!ack) continue;
      assert.equal(Number(ack[1]), index);
      return `${ack[2]} ${ack[3]}`;
    }
  }
  return { move, run };
}

async function prepareFullscreenPointer(directory: string) {
  const tool = join(directory, "fullscreen-pointer");
  if (!process.env.CM_BUILD_ID)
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
    const runner = process.env.CM_BUILD_ID
      ? xctestPointer(directory, pid)
      : undefined;
    const move =
      runner?.move ??
      (async (action: string, coordinates: string[] = []) => {
        const { stdout } = await exec(
          tool,
          [String(pid), action, ...coordinates],
          { timeout: 3000 },
        );
        return stdout.trim();
      });
    async function restore() {
      if (!original) return;
      await move("restore", original);
      original = undefined;
    }
    async function pointer(step: FullscreenPointerStep) {
      if (step === "fullscreen-pointer-restore") {
        assert(original, "No captured fullscreen pointer position");
        return restore();
      }
      assert.equal(step, expected);
      switch (step) {
        case "fullscreen-pointer-start":
          original = (await move("start")).split(" ");
          assert(
            original.length === 2 &&
              original.every((value) => Number.isFinite(Number(value))),
          );
          expected = "fullscreen-pointer-park";
          break;
        case "fullscreen-pointer-compact":
          await move("compact");
          expected = "fullscreen-pointer-park";
          break;
        case "fullscreen-pointer-park":
          await move("park");
          expected = "fullscreen-pointer-reveal";
          break;
        case "fullscreen-pointer-reveal":
          await move("reveal");
          expected = "fullscreen-pointer-hide";
          break;
        case "fullscreen-pointer-hide":
          await move("hide");
          if (++cycles === 2) expected = "fullscreen-pointer-restore";
          else expected = "fullscreen-pointer-compact";
          break;
      }
    }
    return {
      pointer,
      restore,
      async verify() {
        // XCTest may spend 20s collecting crash reports after the final move.
        await runner?.run;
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

export async function checkMacFullscreen(
  directory: string,
  env: NodeJS.ProcessEnv,
  register: (pointer: FullscreenPointer) => () => void,
) {
  const dir = await realpath(directory);
  // XCTest and LaunchServices must resolve the same signed bundle, even
  // when macOS has already registered the fixture that seeded the keychain.
  const bundle = await realpath(macWebviewBundle);
  await exec("/usr/bin/codesign", ["--verify", "--deep", "--strict", bundle]);
  const bin = await macWebviewExecutable(bundle);
  const stdout = join(dir, "fullscreen.stdout");
  const stderr = join(dir, "fullscreen.stderr");
  await Promise.all([writeFile(stdout, ""), writeFile(stderr, "")]);
  const variables = [
    "UMMKA_WEBVIEW_CHECK_PORTS",
    "UMMKA_CHECK_KEYCHAIN",
    "UMMKA_HTTP_TEST_CA",
  ];
  const extra = variables.flatMap((key) => {
    assert(env[key], `missing fixture environment ${key}`);
    return ["--env", `${key}=${env[key]}`];
  });
  const prepare = await prepareFullscreenPointer(dir);
  let pid: number | undefined;
  let driver: ReturnType<typeof prepare> | undefined;
  const release = register(async (step) => {
    if (!driver) {
      const pids = await runningMacFixturePids(bin);
      assert.equal(
        pids.length,
        1,
        "LaunchServices did not identify one fullscreen fixture",
      );
      pid = pids[0];
      driver = prepare(pid);
    }
    await driver.pointer(step);
  });
  const interrupted = new AbortController();
  const interrupt = () => interrupted.abort();
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", interrupt);
  try {
    // Simulate the placement left by an interrupted signed fixture.
    const domain = "io.github.muxx.ummka.http-check";
    await exec("/usr/bin/defaults", [
      "write",
      domain,
      "NSWindow Frame MainWindow",
      "-string",
      "100 100 900 600 0 0 1920 1080 ",
    ]);
    await exec("/usr/bin/defaults", [
      "write",
      domain,
      "MainWindowZoomed",
      "-bool",
      "true",
    ]);
    await exec("/usr/bin/defaults", [
      "write",
      domain,
      "MainWindowFullscreen",
      "-bool",
      "true",
    ]);
    await exec("/usr/bin/open", [
      "-n",
      "-a",
      bundle,
      "--stdout",
      stdout,
      "--stderr",
      stderr,
      "--env",
      "UMMKA_CHECK_SCENARIO=fullscreen-chrome",
      ...extra,
    ]);
    const deadline = Date.now() + 55_000;
    let lastStep: string | undefined;
    while (Date.now() < deadline) {
      interrupted.signal.throwIfAborted();
      const output = await readFile(stdout, "utf8");
      lastStep = output
        .split("\n")
        .filter((line) => line.startsWith("UMMKA_WEBVIEW_STEP "))
        .at(-1);
      if (fullscreenReceipt(output)) {
        assert(driver, "No native fullscreen input was delivered");
        await driver.verify();
        await waitForCompactFrame(async () => {
          try {
            const saved = await exec(
              "/usr/bin/defaults",
              ["read", domain, "NSWindow Frame MainWindow"],
              { timeout: 1000, signal: interrupted.signal },
            );
            return saved.stdout;
          } catch (error) {
            // defaults exits with 1 while the key is absent from the domain.
            if ((error as { code?: number }).code === 1) return undefined;
            throw error;
          }
        }, interrupted.signal);
        console.log(
          "Signed WKWebView retained Search focus and reading position through both AppKit fullscreen control cycles.",
        );
        return;
      }
      await delay(50, undefined, { signal: interrupted.signal });
    }
    throw Error(
      `LaunchServices fullscreen fixture timed out after ${lastStep ?? "launch"}`,
    );
  } finally {
    release();
    try {
      await driver
        ?.restore()
        .catch((error: unknown) =>
          console.error(
            "Could not restore the fullscreen fixture pointer",
            error,
          ),
        );
      await stopMacFixtureBundle(bin, pid);
    } finally {
      process.off("SIGINT", interrupt);
      process.off("SIGTERM", interrupt);
    }
  }
}
