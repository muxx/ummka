import { Channel, invoke } from "@tauri-apps/api/core";

type Decision = { revision: number; denied: boolean };
type Snapshot = Decision & { recovery: number };
type Subscription = {
  listeners: Set<() => void>;
  current?: Snapshot | null;
  id?: number;
};

export function fileImageAccess(rid: number, lifetime: AbortSignal) {
  const files = new Map<string, Subscription>();
  function close(file: string, entry: Subscription) {
    if (files.get(file) === entry) files.delete(file);
    if (entry.id !== undefined && !lifetime.aborted)
      void invoke("unwatch_file_image", { rid, subscription: entry.id }).catch(
        () => {},
      );
  }
  lifetime.addEventListener("abort", () => files.clear(), { once: true });
  return (file: string) => ({
    getSnapshot: () => files.get(file)?.current,
    subscribe(listener: () => void) {
      if (lifetime.aborted) return () => {};
      let active = files.get(file);
      if (!active) {
        const entry: Subscription = { listeners: new Set() };
        active = entry;
        files.set(file, entry);
        const update = (decision: Decision, live: boolean) => {
          if (
            files.get(file) !== entry ||
            (entry.current && decision.revision <= entry.current.revision)
          )
            return;
          entry.current = {
            ...decision,
            recovery:
              decision.denied || !live
                ? (entry.current?.recovery ?? 0)
                : decision.revision,
          };
          for (const notify of entry.listeners) notify();
        };
        const changes = new Channel<Decision>((decision) =>
          update(decision, true),
        );
        void invoke<[number, Decision]>("watch_file_image", {
          rid,
          file,
          changes,
        }).then(
          ([id, initial]) => {
            entry.id = id;
            if (files.get(file) === entry) update(initial, false);
            else close(file, entry);
          },
          () => {
            if (files.get(file) !== entry) return;
            entry.current = null;
            for (const notify of entry.listeners) notify();
          },
        );
      }
      active.listeners.add(listener);
      return () => {
        active.listeners.delete(listener);
        if (!active.listeners.size) close(file, active);
      };
    },
  });
}
