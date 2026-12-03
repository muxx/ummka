import type { ChannelEventNotice } from "./account-channel-events.ts";
import type { DraftLocation } from "./native-rest.ts";

const empty: readonly string[] = [];
const maxTimerDelay = 2_147_483_647n;

const browserClock = {
  now: () => performance.now(),
  after(delay: number, run: () => void) {
    const timer = setTimeout(run, delay);
    return () => clearTimeout(timer);
  },
};

type Signal = { cancel?: () => void };
type Editor = {
  authors: Map<string, Signal>;
  snapshot: readonly string[];
  listeners: Set<() => void>;
};

function editorKey(channelId: string, rootId?: string | null) {
  return rootId ? `${channelId}/${rootId}` : channelId;
}

export function createEditorTyping(
  lifetime: AbortSignal,
  clock = browserClock,
) {
  const editors = new Map<string, Editor>();
  const now = () => BigInt(Math.trunc(clock.now()));

  function editor(key: string) {
    let value = editors.get(key);
    if (!value) {
      value = { authors: new Map(), snapshot: empty, listeners: new Set() };
      editors.set(key, value);
    }
    return value;
  }

  function publish(key: string, value: Editor) {
    value.snapshot = value.authors.size ? [...value.authors.keys()] : empty;
    if (!value.authors.size && !value.listeners.size) editors.delete(key);
    for (const notify of value.listeners) notify();
  }

  function remove(key: string, userId: string) {
    const value = editors.get(key);
    const signal = value?.authors.get(userId);
    if (!value || !signal) return;
    signal.cancel?.();
    value.authors.delete(userId);
    publish(key, value);
  }

  function receive(key: string, userId: string, remainingMs: bigint) {
    const value = editor(key);
    const prior = value.authors.get(userId);
    prior?.cancel?.();
    const signal: Signal = {};
    const expires = now() + remainingMs;
    value.authors.set(userId, signal);
    function expire() {
      // A timer already in the task queue can run after it was cancelled.
      if (value.authors.get(userId) !== signal) return;
      const remaining = expires - now();
      if (remaining <= 0n) remove(key, userId);
      else
        signal.cancel = clock.after(
          Number(remaining > maxTimerDelay ? maxTimerDelay : remaining),
          expire,
        );
    }
    expire();
    if (!prior) publish(key, value);
  }

  function clear() {
    for (const [key, value] of editors) {
      if (!value.authors.size) continue;
      for (const signal of value.authors.values()) signal.cancel?.();
      value.authors.clear();
      publish(key, value);
    }
  }
  lifetime.addEventListener(
    "abort",
    () => {
      clear();
      editors.clear();
    },
    { once: true },
  );

  return {
    clear,
    apply(notice: ChannelEventNotice, intervalMs: string | null) {
      if (lifetime.aborted) return;
      if (intervalMs === null || notice.kind === "reconcile") clear();
      else if (notice.kind === "typing") {
        const remainingMs = BigInt(intervalMs) - BigInt(notice.ageMs);
        if (remainingMs > 0n)
          receive(
            editorKey(notice.channelId, notice.rootId),
            notice.userId,
            remainingMs,
          );
      } else if (notice.kind === "posts") {
        for (const change of notice.changes) {
          if (change.kind === "created" && change.authorId)
            remove(editorKey(change.channelId, change.rootId), change.authorId);
        }
      }
    },
    view({ channelId, rootId }: DraftLocation) {
      const key = editorKey(channelId, rootId);
      return {
        snapshot: () => editors.get(key)?.snapshot ?? empty,
        subscribe(notify: () => void) {
          if (lifetime.aborted) return () => {};
          const value = editor(key);
          value.listeners.add(notify);
          return () => {
            if (
              value.listeners.delete(notify) &&
              !value.listeners.size &&
              !value.authors.size
            )
              editors.delete(key);
          };
        },
      };
    },
  };
}
