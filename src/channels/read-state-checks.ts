import { ResponseError } from "../../vendor/mattermost/index.js";
import { releaseErrorBody } from "../mattermost/account-directory-error.ts";
import type { ReadStateCheck } from "../mattermost/native-rest.ts";
import { temporaryHistoryFailure } from "./workspace-data.ts";

function retryDelay(error: unknown, delay: number) {
  const after =
    error instanceof ResponseError && error.response.headers.get("Retry-After");
  if (!after) return delay;
  const milliseconds = /^\d+$/.test(after)
    ? Number(after) * 1000
    : Date.parse(after) - Date.now();
  return Number.isFinite(milliseconds)
    ? Math.min(2_147_483_647, Math.max(delay, milliseconds))
    : delay;
}

// A temporary REST failure leaves the socket free to acknowledge and receive
// other notices. A newer check of the same scope replaces the delayed one.
export function createReadStateChecks(
  owner: AbortSignal,
  afterPending: (read: () => Promise<void>) => Promise<void>,
  report: (error: unknown) => void,
): ReadStateCheck {
  type Attempt = { timer?: ReturnType<typeof setTimeout> };
  const pending = new Map<string, Attempt>();
  owner.addEventListener(
    "abort",
    () => {
      for (const attempt of pending.values()) clearTimeout(attempt.timer);
      pending.clear();
    },
    { once: true },
  );
  return async (key, read, delivery) => {
    const active = AbortSignal.any([owner, delivery]);
    active.throwIfAborted();
    clearTimeout(pending.get(key)?.timer);
    const attempt: Attempt = {};
    pending.set(key, attempt);
    async function check(signal: AbortSignal, delay: number): Promise<void> {
      if (pending.get(key) !== attempt) return;
      try {
        signal.throwIfAborted();
        await read(signal);
      } catch (error) {
        if (!signal.aborted && temporaryHistoryFailure(error)) {
          if (error instanceof ResponseError) releaseErrorBody(error);
          if (pending.get(key) !== attempt) return;
          attempt.timer = setTimeout(
            () => {
              void afterPending(() =>
                check(owner, Math.min(30_000, delay * 2)),
              ).catch((cause) => {
                if (!owner.aborted) report(cause);
              });
            },
            retryDelay(error, delay),
          );
          return;
        }
        if (pending.get(key) === attempt) pending.delete(key);
        signal.throwIfAborted();
        if (
          error instanceof ResponseError &&
          [403, 404].includes(error.response.status)
        ) {
          releaseErrorBody(error);
          return;
        }
        throw error;
      }
      if (pending.get(key) === attempt) pending.delete(key);
    }
    await check(active, 1000);
  };
}
