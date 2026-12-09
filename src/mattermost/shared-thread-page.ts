import {
  releaseAbortSignal,
  withAbortSignals,
} from "../device/abort-signal.ts";
import { historyPageSize } from "./channel-history-page.ts";
import type { ThreadPageRequest } from "./thread-page.ts";

// A foreground visit and the account synchronizer can request the same signed
// observation. Keep it alive until the last interested caller leaves.
export function shareThreadPage<T>(
  fetch: (query: ThreadPageRequest, signal: AbortSignal) => Promise<T>,
  lifetime: AbortSignal,
) {
  type Request = {
    owner: AbortController;
    result: Promise<T>;
    readers: number;
  };
  const pending = new Map<string, Request>();
  return async (query: ThreadPageRequest, signal?: AbortSignal): Promise<T> => {
    const active = signal ? AbortSignal.any([signal, lifetime]) : lifetime;
    active.throwIfAborted();
    const key = JSON.stringify([
      query.channelId,
      query.rootId,
      query.collapsedThreads,
      query.direction,
      query.cursor?.id,
      query.cursor?.createAt,
      query.fromCreateAt,
      query.perPage ?? historyPageSize,
    ]);
    let request = pending.get(key);
    if (!request) {
      const owner = new AbortController();
      const result = withAbortSignals(
        [owner.signal, lifetime],
        (requestSignal) => fetch(query, requestSignal),
      ).finally(() => {
        if (pending.get(key)?.owner === owner) pending.delete(key);
      });
      request = { owner, result, readers: 0 };
      pending.set(key, request);
    }
    const shared = request;
    shared.readers++;
    let cancel!: () => void;
    const cancelled = new Promise<never>((_, reject) => {
      cancel = () => reject(active.reason);
      active.addEventListener("abort", cancel, { once: true });
      if (active.aborted) cancel();
    });
    try {
      const result = await Promise.race([shared.result, cancelled]);
      active.throwIfAborted();
      return result;
    } finally {
      active.removeEventListener("abort", cancel);
      if (signal) releaseAbortSignal(active);
      shared.readers--;
      if (!shared.readers && pending.get(key) === shared) {
        pending.delete(key);
        shared.owner.abort(active.reason);
      }
    }
  };
}
