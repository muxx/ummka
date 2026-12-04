import { ResponseError } from "../../vendor/mattermost/index.js";
import {
  directoryErrorCause,
  releaseErrorBody,
} from "../mattermost/account-directory-error.ts";
import type { ReadStateCheck } from "../mattermost/native-rest.ts";
import { waitForActiveRead } from "../mattermost/read-reconciliation.ts";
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
  onTeamDenied?: () => void,
): ReadStateCheck {
  type Attempt = {
    controller: AbortController;
    timer?: ReturnType<typeof setTimeout>;
  };
  const pending = new Map<string, Attempt>();
  owner.addEventListener(
    "abort",
    () => {
      for (const attempt of pending.values()) clearTimeout(attempt.timer);
      pending.clear();
    },
    { once: true },
  );
  const schedule: ReadStateCheck = async (key, read, delivery, onDenied) => {
    owner.throwIfAborted();
    delivery.throwIfAborted();
    const previous = pending.get(key);
    if (previous) {
      clearTimeout(previous.timer);
      previous.controller.abort();
    }
    const attempt: Attempt = { controller: new AbortController() };
    const active = AbortSignal.any([owner, attempt.controller.signal]);
    pending.set(key, attempt);
    function retry(error: unknown, delay: number) {
      if (pending.get(key) !== attempt) return;
      attempt.timer = setTimeout(
        () => {
          void afterPending(() =>
            check(active, Math.min(30_000, delay * 2)),
          ).catch((cause) => {
            if (!active.aborted) report(cause);
          });
        },
        retryDelay(error, delay),
      );
    }
    async function check(signal: AbortSignal, delay: number): Promise<void> {
      if (pending.get(key) !== attempt) return;
      try {
        signal.throwIfAborted();
        const published = await waitForActiveRead(signal, read(signal));
        signal.throwIfAborted();
        // An ordered SQLite publication returns false if another reservation replaced it.
        if (published === false) {
          retry(undefined, delay);
          return;
        }
      } catch (failure) {
        const error = directoryErrorCause(failure);
        if (attempt.controller.signal.aborted) {
          if (error instanceof ResponseError) releaseErrorBody(error);
          return;
        }
        if (!signal.aborted && temporaryHistoryFailure(error)) {
          if (error instanceof ResponseError) releaseErrorBody(error);
          retry(error, delay);
          return;
        }
        if (pending.get(key) === attempt) pending.delete(key);
        signal.throwIfAborted();
        if (
          error instanceof ResponseError &&
          [403, 404].includes(error.response.status)
        ) {
          releaseErrorBody(error);
          if (key.startsWith("team/")) onTeamDenied?.();
          onDenied?.(error, signal);
          return;
        }
        throw failure;
      }
      if (pending.get(key) === attempt) pending.delete(key);
    }
    await check(AbortSignal.any([active, delivery]), 1000);
  };
  return schedule;
}

// Membership verification belongs to the account, even after the team that
// received the denial closes. Socket receipt delivery can continue meanwhile.
export function createAccountRosterCheck(
  owner: AbortSignal,
  read: (signal: AbortSignal) => Promise<boolean>,
  report: (error: unknown) => void,
) {
  const schedule = createReadStateChecks(owner, (task) => task(), report);
  return () => {
    if (!owner.aborted) {
      void schedule("teamDirectory", read, owner).catch((error) => {
        if (!owner.aborted) report(error);
      });
    }
  };
}
