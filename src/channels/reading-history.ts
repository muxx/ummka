// One history per window and signed-in connection. A visit belongs to the
// screen we leave, but only becomes a step once its destination is shown.
export function createReadingHistory<Place extends NonNullable<unknown>>() {
  const entries: Place[] = [];
  const listeners = new Set<() => void>();
  let active = new AbortController();
  let revision = 0;
  let returning: AbortController | undefined;
  function interrupt() {
    const previous = active;
    if (previous.signal.aborted) return;
    active = new AbortController();
    previous.abort();
  }
  function publish() {
    revision++;
    // A confirmed navigation invalidates a Back write already in the queue.
    returning?.abort();
    returning = undefined;
    for (const listener of listeners) listener();
  }
  function reset() {
    entries.length = 0;
    publish();
  }
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => entries.at(-1),
    hasPrevious: () => entries.length > 0,
    first<Result>(
      select: (place: Place) => Result | undefined,
      within: (place: Place) => boolean = () => true,
    ) {
      let start = entries.length;
      while (start && within(entries[start - 1])) start--;
      for (let i = start; i < entries.length; i++) {
        const match = select(entries[i]);
        if (match !== undefined) return match;
      }
    },
    discardWhile(matches: (place: Place) => boolean) {
      const length = entries.length;
      while (entries.length && matches(entries[entries.length - 1]))
        entries.pop();
      if (entries.length !== length) publish();
    },
    capture(place: Place) {
      const { signal } = active;
      const start = revision;
      return {
        signal,
        shown() {
          if (signal.aborted || start !== revision) return;
          entries.push(place);
          if (entries.length > 40) entries.shift();
          publish();
        },
      };
    },
    beginReturn(caller: AbortSignal) {
      const origin = entries.at(-1);
      if (origin === undefined) return;
      returning?.abort();
      returning = new AbortController();
      const signal = AbortSignal.any([caller, active.signal, returning.signal]);
      // A newer visit can have the same address, even the same object.
      const start = revision;
      const current = () => !signal.aborted && start === revision;
      return {
        origin,
        signal,
        current,
        commit() {
          if (!current()) return false;
          returning = undefined;
          entries.pop();
          publish();
          return true;
        },
      };
    },
    interrupt,
    clear() {
      interrupt();
      reset();
    },
    close() {
      active.abort();
      reset();
    },
  };
}
