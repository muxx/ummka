import { useMemo, useReducer } from "react";
import { requestedMentionNames } from "./published-mentions.ts";

export function useRenderedMentions(account: AbortSignal) {
  const [revision, update] = useReducer((n: number) => n + 1, 0);
  const registry = useMemo(() => {
    const channels = new Map<string | undefined, Map<string, number>>();
    return {
      channels,
      register(handle: string, channel: string | undefined) {
        if (account.aborted) return;
        const counts = channels.get(channel) ?? new Map<string, number>();
        channels.set(channel, counts);
        const count = counts.get(handle) ?? 0;
        counts.set(handle, count + 1);
        if (!count) update();
        return () => {
          const left = (counts.get(handle) ?? 1) - 1;
          if (left) counts.set(handle, left);
          else {
            counts.delete(handle);
            if (!counts.size) channels.delete(channel);
            update();
          }
        };
      },
    };
  }, [account]);
  // The token layout effects are batched by React before the next paint.
  // biome-ignore lint/correctness/useExhaustiveDependencies: revision tracks membership in the mounted token registry.
  return useMemo(() => {
    const all = new Set<string>();
    const channels = new Map<string, string[]>();
    for (const [channel, names] of registry.channels) {
      for (const handle of names.keys()) all.add(handle);
      if (channel) channels.set(channel, [...names.keys()].sort());
    }
    return {
      usernames: requestedMentionNames(all),
      channels,
      register: registry.register,
    };
  }, [registry, revision]);
}
