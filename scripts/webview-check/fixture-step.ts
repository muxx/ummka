import { invoke } from "@tauri-apps/api/core";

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
