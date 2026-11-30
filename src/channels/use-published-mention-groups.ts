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
  const [currentScope, names] = useMemo(
    () => JSON.parse(key) as [PublishedGroupScope | null, string[]],
    [key],
  );
  const [result, setResult] = useState<{
    account: Account;
    key: string;
    groups: Groups;
  }>();
  useEffect(() => {
    if (!currentScope || !names.length || account.lifetime.aborted) return;
    const owner = new AbortController();
    const signal = AbortSignal.any([owner.signal, account.lifetime]);
    const { channel, team, policy } = currentScope;
    void readVisibleMentionGroups(account, channel, team, names, policy, signal)
      .then((result) => {
        if (!signal.aborted && result.kind === "ready") {
          setResult({
            account,
            key,
            groups: new Map(
              result.groups.map((group) => [group.handle, group]),
            ),
          });
        }
      })
      .catch(() => {
        // A failed permission-scoped lookup confirms no group target.
        if (!signal.aborted) setResult({ account, key, groups: noGroups });
      });
    return () => owner.abort();
  }, [account, currentScope, names, key]);
  return result?.account === account &&
    result.key === key &&
    !account.lifetime.aborted
    ? result.groups
    : noGroups;
}
