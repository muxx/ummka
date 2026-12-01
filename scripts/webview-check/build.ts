import { randomUUID } from "node:crypto";
import { cp, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { build } from "vite";
import appConfig from "../../src-tauri/tauri.conf.json" with { type: "json" };

export async function buildWebviewFixture(
  dir: string,
  ports: number[],
  platform: "macos" | "android",
  externalHref?: string,
  workspaceBackOnly = false,
) {
  const frontendDist = join(dir, "ui");
  const traceOffline = process.env.UMMKA_OFFLINE_TRACE === "1";
  const traceFile = join(
    process.cwd(),
    "scripts/webview-check/offline-launch-trace.ts",
  );
  await build({
    configFile: false,
    root: "scripts/webview-check",
    plugins: traceOffline
      ? [
          {
            name: "trace-offline-startup-ipc",
            enforce: "pre",
            transform(source, id) {
              if (!id.endsWith("/@tauri-apps/api/core.js")) return;
              const invoke =
                "return window.__TAURI_INTERNALS__.invoke(cmd, args, options);";
              if (!source.includes(invoke))
                throw Error(
                  "The diagnostic requires the pinned Tauri invoke entry",
                );
              return `import { traceOfflineInvoke } from ${JSON.stringify(traceFile)};
${source.replace(
  invoke,
  "return traceOfflineInvoke(cmd, args, () => window.__TAURI_INTERNALS__.invoke(cmd, args, options));",
)}`;
            },
          },
        ]
      : [],
    define: {
      "import.meta.env.UMMKA_OFFLINE_TRACE": traceOffline,
      "import.meta.env.UMMKA_PLATFORM": JSON.stringify(
        platform === "macos" ? "darwin" : platform,
      ),
      "import.meta.env.VITE_UMMKA_CHECK_EXTERNAL_HREF": JSON.stringify(
        externalHref ?? "",
      ),
      "import.meta.env.UMMKA_INBOX_FOCUS":
        platform === "macos" &&
        process.env.UMMKA_CHECK_MACOS_INBOX_FOCUS === "1",
      "import.meta.env.UMMKA_VISIBLE_PDF_SCROLL":
        platform === "android" ||
        process.env.RUNNER_ENVIRONMENT === "github-hosted" ||
        process.env.UMMKA_CHECK_MACOS_PDF_SCROLL === "1",
      "import.meta.env.VITE_UMMKA_PIXEL_PORT": JSON.stringify(ports[4]),
      "import.meta.env.VITE_UMMKA_CHECK_PORTS": JSON.stringify(
        ports.slice(0, 3).join(","),
      ),
      "import.meta.env.VITE_UMMKA_CHECK_CACHE_RESTART_PORT": JSON.stringify(
        ports[3],
      ),
      "import.meta.env.VITE_UMMKA_CHECK_WORKSPACE_BACK":
        JSON.stringify(workspaceBackOnly),
    },
    build: { outDir: frontendDist },
  });
  // Vite copied the fixture’s terminal page. Add the application assets without replacing it.
  for (const entry of await readdir("public")) {
    await cp(join("public", entry), join(frontendDist, entry), {
      recursive: true,
      force: false,
      errorOnExist: true,
    });
  }
  const capabilityDir = "src-tauri/capabilities";
  const installed = await Promise.all(
    (await readdir(capabilityDir))
      .filter((file) => file.endsWith(".json"))
      .map(
        async (file) =>
          (
            JSON.parse(await readFile(join(capabilityDir, file), "utf8")) as {
              identifier: string;
            }
          ).identifier,
      ),
  );
  return JSON.stringify({
    ...(platform === "macos" && {
      identifier: "io.github.muxx.ummka.http-check",
      productName: "ummka-http-check",
    }),
    build: { frontendDist, beforeBuildCommand: null },
    plugins: {
      ummkaFixture: {
        dataPort: ports[0],
        cacheRestartPort: ports[3],
        imagePixelPort: ports[4],
        ...(platform === "macos" && { webkitStore: randomUUID() }),
      },
    },
    app: {
      windows: [
        {
          ...appConfig.app.windows[0],
          label: "main",
          visible: platform === "android",
          // Keep layout observers running in the hidden macOS test window.
          ...(platform === "macos" && { backgroundThrottling: "disabled" }),
        },
      ],
      ...(platform === "macos" && {
        security: {
          capabilities: [
            ...installed,
            {
              identifier: "fixture-window-visibility",
              webviews: ["main"],
              local: true,
              permissions: [
                "core:window:allow-show",
                "core:window:allow-hide",
                "core:window:allow-set-focus",
              ],
            },
          ],
        },
        appDirectoriesOverride: { localData: join(dir, "data") },
      }),
    },
  });
}
