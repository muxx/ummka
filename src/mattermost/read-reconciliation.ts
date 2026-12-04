import { directoryProblem } from "./account-directory-error.ts";

// A retired delivery stops waiting. The underlying action keeps its own owner.
export function waitForActiveRead<T>(signal: AbortSignal, work: Promise<T>) {
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(signal.reason);
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
    void work
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", stop));
  });
}

// Independent scopes can still publish after a local read fails. Session loss
// applies to the whole account and must reach the session owner immediately.
export async function reconcileReadScopes(
  signal: AbortSignal,
  reads: readonly (Promise<unknown> | undefined)[],
) {
  const results = Promise.all(
    reads.map(async (read) => {
      try {
        await read;
      } catch (error) {
        if (typeof directoryProblem(error) === "string") throw error;
        return { error };
      }
    }),
  );
  try {
    const failed = (await waitForActiveRead(signal, results)).find(
      (result) => result !== undefined,
    );
    if (failed) throw failed.error;
  } catch (error) {
    if (!signal.aborted) throw error;
  }
}
