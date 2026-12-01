import { useEffect, useMemo, useState } from "react";
import { readVisibleMentionGroups } from "./group-mention-audience.ts";

type Read = Parameters<typeof readVisibleMentionGroups>;
export type PublishedGroupScope = {
  channel: Read[1];
  team: Read[2];
  policy: Read[4];
};
type Account = Read[0] & { lifetime: AbortSignal };
type Groups = ReadonlyMap<string, { id: string; handle: string }>;
const noGroups: Groups = new Map();

export function usePublishedMentionGroups(
  account: Account,
  scope: PublishedGroupScope | null,
  handles: readonly string[],
) {
  const key = JSON.stringify([scope, handles]);
  const lookup = useMemo(() => {
    const [scope, names] = JSON.parse(key) as [
      PublishedGroupScope | null,
      string[],
    ];
    return { account, scope, names };
  }, [account, key]);
  const [result, setResult] = useState<{
    lookup: typeof lookup;
    groups: Groups;
  }>();
  useEffect(() => {
    const { account, scope, names } = lookup;
    if (!scope || !names.length || account.lifetime.aborted) return;
    const owner = new AbortController();
    const signal = AbortSignal.any([owner.signal, account.lifetime]);
    const { channel, team, policy } = scope;
    void readVisibleMentionGroups(account, channel, team, names, policy, signal)
      .then((result) => {
        if (!signal.aborted && result.kind === "ready") {
          setResult({
            lookup,
            groups: new Map(
              result.groups.map((group) => [group.handle, group]),
            ),
          });
        }
      })
      .catch(() => {
        // A failed permission-scoped lookup confirms no group target.
        if (!signal.aborted) setResult({ lookup, groups: noGroups });
      });
    return () => owner.abort();
  }, [lookup]);
  return result?.lookup === lookup && !account.lifetime.aborted
    ? result.groups
    : noGroups;
}
