export type ActivePostAttempt = { startedAt: number; finished: AbortSignal };

type Attempt = { pendingId: string; attempt: number };
type Conversation = { channelId: string; rootId?: string | null };

function attemptKey({ pendingId, attempt }: Attempt) {
  return `${pendingId}:${attempt}`;
}

function conversationKey({ channelId, rootId }: Conversation) {
  return `${channelId}/${rootId ?? ""}`;
}

/** Requests owned by one open account connection, including while its views are unmounted. */
export function createPostActivity() {
  const active = new Map<
    string,
    { topic: string; startedAt: number; controller: AbortController }
  >();
  let events: EventTarget | undefined = new EventTarget();

  return {
    current(attempt: Attempt): ActivePostAttempt | undefined {
      const entry = active.get(attemptKey(attempt));
      return (
        entry && {
          startedAt: entry.startedAt,
          finished: entry.controller.signal,
        }
      );
    },
    isSending(attempt: Attempt) {
      return active.has(attemptKey(attempt));
    },
    subscribe(location: Conversation, changed: () => void) {
      const target = events;
      const topic = conversationKey(location);
      const listener = () => changed();
      target?.addEventListener(topic, listener);
      return () => target?.removeEventListener(topic, listener);
    },
    start(post: Attempt & Conversation) {
      const key = attemptKey(post);
      const topic = conversationKey(post);
      const controller = new AbortController();
      if (events) {
        active.set(key, { topic, startedAt: performance.now(), controller });
        events.dispatchEvent(new Event(topic));
      }
      return {
        requestSettled: () => controller.abort(),
        release() {
          controller.abort();
          if (active.get(key)?.controller !== controller) return;
          active.delete(key);
          events?.dispatchEvent(new Event(topic));
        },
      };
    },
    close() {
      const target = events;
      events = undefined;
      const topics = new Set(Array.from(active.values(), ({ topic }) => topic));
      for (const entry of active.values()) entry.controller.abort();
      active.clear();
      for (const topic of topics) target?.dispatchEvent(new Event(topic));
    },
  };
}
