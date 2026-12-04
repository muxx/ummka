import type {
  acquireAccountOriginal,
  OriginalAcquisitionOptions,
  OriginalProgress,
} from "./original-acquisition.ts";

export type ObservedOriginal =
  | {
      status:
        | "checking"
        | "missing"
        | "ready"
        | "cancelled"
        | "busy"
        | "closed";
    }
  | ({ status: "receiving" | "cancelling" } & OriginalProgress)
  | { status: "failed"; error: unknown };

type Entry = {
  state: ObservedOriginal;
  listeners: EventTarget | undefined;
  count: number;
  transfer?: AbortController;
  whileObserved?: boolean;
};

type Acquire = (
  fileId: string,
  options: OriginalAcquisitionOptions,
) => ReturnType<typeof acquireAccountOriginal>;

/** One account connection owns active work even when its last reader closes. */
export function createOriginalObservations(
  present: (fileId: string) => Promise<boolean>,
  acquire: Acquire,
) {
  const entries = new Map<string, Entry>();
  let closed = false;

  function publish(entry: Entry, state: ObservedOriginal) {
    entry.state = state;
    entry.listeners?.dispatchEvent(new Event("change"));
  }

  function release(id: string, entry: Entry) {
    if (!entry.count && !entry.transfer && entries.get(id) === entry) {
      entries.delete(id);
    }
  }

  async function inspect(id: string, entry: Entry) {
    let state: ObservedOriginal;
    try {
      state = { status: (await present(id)) ? "ready" : "missing" };
    } catch (error) {
      state = { status: "failed", error };
    }
    if (entries.get(id) === entry && entry.state.status === "checking") {
      publish(entry, state);
    }
  }

  async function start(id: string, entry: Entry) {
    if (entry.transfer || closed) return;
    const transfer = new AbortController();
    entry.transfer = transfer;
    publish(entry, { status: "receiving", writtenBytes: 0n, totalBytes: null });
    let state: ObservedOriginal;
    try {
      const result = await acquire(id, {
        signal: transfer.signal,
        onProgress: (progress) => {
          if (
            !closed &&
            entry.transfer === transfer &&
            !transfer.signal.aborted
          ) {
            publish(entry, { status: "receiving", ...progress });
          }
        },
      });
      state = { status: result.status };
    } catch (error) {
      state = { status: "failed", error };
    }
    if (entry.transfer !== transfer) return;
    entry.transfer = undefined;
    publish(entry, state);
    release(id, entry);
  }

  return {
    observe(id: string, changed: (state: ObservedOriginal) => void) {
      if (closed) throw "unknown_connection";
      const existing = entries.get(id);
      const entry: Entry = existing ?? {
        state: { status: "checking" },
        listeners: new EventTarget(),
        count: 0,
      };
      entries.set(id, entry);
      let attached = true;
      let previous: ObservedOriginal | undefined;
      const notify = () => {
        if (previous === entry.state) return;
        previous = entry.state;
        changed(previous);
      };
      entry.count++;
      entry.listeners?.addEventListener("change", notify);
      const detach = () => {
        if (!attached) return;
        attached = false;
        entry.listeners?.removeEventListener("change", notify);
        entry.count--;
        if (!entry.count && entry.whileObserved && entry.transfer)
          entry.transfer.abort();
        release(id, entry);
      };
      try {
        notify();
      } catch (error) {
        detach();
        throw error;
      } finally {
        if (
          !existing &&
          entries.get(id) === entry &&
          entry.state.status === "checking"
        ) {
          void inspect(id, entry);
        }
      }

      return {
        start(lifetime: "account" | "whileObserved" = "account") {
          if (!attached) return;
          if (!entry.transfer || lifetime === "account")
            entry.whileObserved = lifetime === "whileObserved";
          void start(id, entry);
        },
        cancel() {
          if (
            closed ||
            !attached ||
            !entry.transfer ||
            entry.state.status !== "receiving"
          )
            return;
          const transfer = entry.transfer;
          const { writtenBytes, totalBytes } = entry.state;
          publish(entry, { status: "cancelling", writtenBytes, totalBytes });
          transfer.abort();
        },
        close: detach,
      };
    },
    close() {
      if (closed) return;
      closed = true;
      for (const entry of entries.values()) {
        const transfer = entry.transfer;
        entry.transfer = undefined;
        transfer?.abort();
        publish(entry, { status: "closed" });
        entry.listeners = undefined;
      }
      entries.clear();
    },
  };
}
