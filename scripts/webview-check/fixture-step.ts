import { invoke } from "@tauri-apps/api/core";

import {
  mediaBackTimeout,
  mediaSelectionTimeout,
} from "../native-http/android-media-timing.ts";

export async function fixtureDeadline<T>(
  step: string,
  operation: () => Promise<T> | T,
  timeout = 30_000,
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(Error(`Fixture timed out waiting for ${step}`)),
      timeout,
    );
  });
  try {
    return await Promise.race([operation(), expired]);
  } finally {
    clearTimeout(timer);
  }
}

export async function fixtureStep<T>(
  step: string,
  operation: () => Promise<T> | T,
  timeout?: number,
) {
  try {
    return await fixtureDeadline(
      step,
      async () => {
        await invoke("trace_webview_check", { step, finished: false });
        const result = await operation();
        await invoke("trace_webview_check", { step, finished: true });
        return result;
      },
      timeout,
    );
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`${step}: ${detail}`, { cause: error });
  }
}

export function androidFixtureStep<T>(
  step: string,
  operation: () => Promise<T> | T,
) {
  return navigator.userAgent.includes("Android")
    ? fixtureStep(step, operation)
    : operation();
}

// The host waits for Android activity focus and then for successive picker controls.
// Return the native result before timing the WebView's upload assertions.
export function androidMediaPickerStep<T>(
  media: "gallery" | "camera",
  action: "back" | "selection",
  hostStart: number,
  operation: (expiresAt: number) => Promise<T>,
) {
  const timeout = action === "back" ? mediaBackTimeout : mediaSelectionTimeout;
  // The host sampled its own monotonic clock before this WebView timer starts.
  const expiresAt = hostStart + timeout;
  return fixtureStep(
    `android-${media}-${action}`,
    () => operation(expiresAt),
    timeout,
  );
}
