import { useMemo, useSyncExternalStore } from "react";

// One message can be mounted in several panes. Keep its snapshot even when
// all copies scroll out of view, until the operation completes.
export function postValues<T>() {
  const values = new Map<string, T>();
  const listeners = new Map<string, Set<() => void>>();
  function set(id: string, value: T | null) {
    if (value === null) values.delete(id);
    else values.set(id, value);
    for (const listener of listeners.get(id) ?? []) listener();
  }
  return {
    set,
    clear() {
      for (const id of values.keys()) set(id, null);
    },
    row(id: string) {
      return {
        snapshot: () => values.get(id) ?? null,
        subscribe(notify: () => void) {
          const group = listeners.get(id) ?? new Set<() => void>();
          group.add(notify);
          listeners.set(id, group);
          return () => {
            group.delete(notify);
            if (!group.size) listeners.delete(id);
          };
        },
      };
    },
  };
}

export function usePostValue<T>(
  values: Pick<ReturnType<typeof postValues<T>>, "row">,
  id: string,
) {
  const row = useMemo(() => values.row(id), [values, id]);
  return useSyncExternalStore(row.subscribe, row.snapshot);
}
