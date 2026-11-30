import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { get } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { buildWebviewFixture } from "../webview-check/build.ts";
import { checkMacWebview } from "../webview-check/macos.ts";
import { checkAndroid } from "./android.ts";
import { macExternalLinkReceiver } from "./external-link.ts";
import { startFixture } from "./fixture.ts";

const platform = process.argv[2];
assert(
  platform === "macos" || platform === "android",
  "expected macos or android",
);
const workspaceBackOnly = process.argv[3] === "workspace-back";
const inboxOnly = process.argv[3] === "thread-inbox";
const fullscreenFocus = process.argv[3] === "fullscreen-focus";
const fullSuite = !workspaceBackOnly && !inboxOnly && !fullscreenFocus;
assert(
  process.argv.length === 3 ||
    (process.argv.length === 4 && platform === "macos" && !fullSuite),
  "expected optionally 'workspace-back', 'thread-inbox' or 'fullscreen-focus' for macOS",
);
const dir = await mkdtemp(join(tmpdir(), "ummka-http-"));
const external =
  platform === "macos" && fullSuite ? await macExternalLinkReceiver() : null;
try {
  const fixture = await startFixture(dir, external?.receipt);
  try {
    if (fullscreenFocus) {
      await new Promise<void>((resolve, reject) => {
        get(
          {
            host: "127.0.0.1",
            port: fixture.webviewPorts[1],
            ca: fixture.ca,
            path: "/api/v4/system/ping?step=before",
            signal: AbortSignal.timeout(3000),
          },
          (response) => {
            response.resume();
            if (response.statusCode === 204) resolve();
            else
              reject(
                Error(
                  `Could not establish zero fixture connections: ${response.statusCode}`,
                ),
              );
          },
        ).on("error", reject);
      });
    }
    const config = await buildWebviewFixture(
      dir,
      fixture.webviewPorts,
      platform,
      external?.href,
      workspaceBackOnly,
    );
    if (platform === "android")
      await checkAndroid(
        dir,
        fixture.ports,
        fixture.webviewPorts,
        fixture.ca,
        config,
        fixture.onAndroidInputReady,
        fixture.lastNativeProbe,
        fixture.webviewProgress,
      );
    else {
      if (fullSuite) {
        const result = await promisify(execFile)(
          "cargo",
          [
            "test",
            "--locked",
            "--features",
            "native-http-check",
            "--lib",
            "native_http::checks::wire",
            "--",
            "--exact",
            "--nocapture",
          ],
          {
            cwd: "src-tauri",
            timeout: 300_000,
            env: {
              ...process.env,
              UMMKA_HTTP_PORTS: fixture.ports.join(","),
              UMMKA_HTTP_TEST_CA: join(dir, "trusted.pem"),
            },
          },
        );
        assert.match(result.stdout, /1 passed/);
      }
      try {
        await checkMacWebview(
          fixture.webviewPorts,
          dir,
          config,
          {
            registerKey: fixture.onMacInputReady,
            registerFullscreenPointer: fixture.onMacFullscreenPointerReady,
            progress: fixture.webviewProgress,
          },
          {
            workspaceBackOnly,
            inboxOnly,
            fullscreenFocus,
            externalHandoff: external !== null,
          },
        );
      } catch (error) {
        console.error("macOS WebView fixture:", fixture.webviewProgress());
        throw error;
      }
    }
    if (fullSuite) {
      external?.verify();
      fixture.verify(platform === "android");
      console.log(
        `Generated Mattermost requests verified in the ${platform} WebView: installation profile, users, team channels, channel history and JSON profile batches, HTTP states, TLS and abort.`,
      );
      console.log(
        `Native HTTP verified on ${platform}: installation scope, TLS, connection reuse, HTTP/2 streams, redirects, cookies, cancellation and disconnects.`,
      );
    }
  } finally {
    fixture.close();
  }
} finally {
  external?.close();
  await rm(dir, { recursive: true, force: true });
}
