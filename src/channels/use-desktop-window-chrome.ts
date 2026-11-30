import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useState } from "react";
import { usesMacOSOverlay } from "../build-platform.ts";

type ChromeMode = "windowed" | "fullscreen" | "fullscreenControls";
type ChromeSnapshot = { mode: ChromeMode; revision: number };

export async function observeDesktopWindowChrome(
  update: (mode: ChromeMode) => void,
  signal: AbortSignal,
) {
  if (signal.aborted) return;
  let revision = -1;
  function receive(snapshot: ChromeSnapshot) {
    if (signal.aborted || snapshot.revision <= revision) return;
    revision = snapshot.revision;
    update(snapshot.mode);
  }
  const stop = await listen<ChromeSnapshot>(
    "desktop-window-chrome-changed",
    ({ payload }) => receive(payload),
    { target: { kind: "Webview", label: "main" } },
  );
  if (signal.aborted) {
    stop();
    return;
  }
  signal.addEventListener("abort", stop, { once: true });
  const snapshot = await invoke<ChromeSnapshot>("read_desktop_window_chrome");
  receive(snapshot);
}

export function useDesktopWindowChrome() {
  const [mode, setMode] = useState<ChromeMode>("windowed");
  useEffect(() => {
    if (!usesMacOSOverlay) return;
    const owner = new AbortController();
    void observeDesktopWindowChrome(setMode, owner.signal).catch(() =>
      owner.abort(),
    );
    return () => owner.abort();
  }, []);
  return mode;
}
