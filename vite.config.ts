import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig(({ command }) => {
  const updateBuild =
    command === "build" && process.env.UMMKA_RELEASE_UPDATES === "1";
  const token = updateBuild ? process.env.POSTHOG_PROJECT_TOKEN : undefined;
  if (updateBuild && process.env.GITHUB_REF_TYPE === "tag" && !token) {
    throw new Error("Missing POSTHOG_PROJECT_TOKEN for the release build");
  }
  return {
    plugins: [react()],
    // Keep media queries readable by the system WebView on macOS 11.
    build: { cssTarget: ["safari14", "chrome111"] },
    define: {
      // iOS measures the keyboard against the unchanged layout viewport.
      "import.meta.env.UMMKA_VIEWPORT_RESIZE": JSON.stringify(
        process.env.TAURI_ENV_PLATFORM === "ios"
          ? "resizes-visual"
          : "resizes-content",
      ),
      "import.meta.env.UMMKA_POSTHOG_PROJECT_TOKEN": JSON.stringify(
        token ?? "",
      ),
      "import.meta.env.UMMKA_RELEASE_UPDATES": JSON.stringify(
        process.env.UMMKA_RELEASE_UPDATES ?? "",
      ),
      "import.meta.env.UMMKA_PLATFORM": JSON.stringify(
        process.env.TAURI_ENV_PLATFORM ?? "",
      ),
    },
    server: { host: process.env.TAURI_DEV_HOST, port: 1420, strictPort: true },
  };
});
