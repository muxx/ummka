import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { openAccountRestConnection } from "../mattermost/native-rest.ts";

type Account = Pick<
  Awaited<ReturnType<typeof openAccountRestConnection>>,
  | "readReactionActivity"
  | "subscribeToReactionActivity"
  | "setCompactActivityTab"
>;
type Activity = Awaited<ReturnType<Account["readReactionActivity"]>>;
export type ActivityTab = Activity["compactTab"];
const initial: Activity = {
  membership: "",
  compactTab: "mentions",
};

// Native commands can reach SQLite out of order. Keep the queue across
// workspace remounts, scoped to this connection and team.
const tabWrites = new WeakMap<Account, Map<string, Promise<void>>>();
function afterTabWrites(
  account: Account,
  teamId: string,
  operation: () => Promise<Activity>,
) {
  const prior = tabWrites.get(account)?.get(teamId);
  return prior ? prior.then(operation) : operation();
}

function writeTab(
  account: Account,
  teamId: string,
  tab: ActivityTab,
  membership: string,
) {
  const writes = tabWrites.get(account) ?? new Map<string, Promise<void>>();
  tabWrites.set(account, writes);
  const result = afterTabWrites(account, teamId, () =>
    account.setCompactActivityTab(teamId, tab, membership),
  );
  const settled = result.then(release, release);
  function release() {
    if (writes.get(teamId) === settled) writes.delete(teamId);
  }
  writes.set(teamId, settled);
  return result;
}

export function useReactionActivity(account: Account, teamId: string) {
  const [saved, setSaved] = useState(initial);
  const [ready, setReady] = useState(false);
  const order = useRef(0);
  const pendingTab = useRef<ActivityTab | undefined>(undefined);
  const retryRead = useRef<(() => void) | undefined>(undefined);
  const observe = useCallback((response: Promise<Activity>) => {
    const revision = ++order.current;
    return response.then(
      (value) => {
        if (revision === order.current) {
          if (value) {
            retryRead.current = undefined;
            setSaved((previous) =>
              previous.membership === value.membership &&
              previous.compactTab === value.compactTab
                ? previous
                : value,
            );
          }
          setReady(true);
        }
      },
      () => {
        if (revision === order.current) setReady(true);
      },
    );
  }, []);
  useLayoutEffect(() => {
    pendingTab.current = undefined;
    setSaved(initial);
    setReady(!account.readReactionActivity);
    if (!account.readReactionActivity) return;
    let reading = false,
      changed = false,
      closed = false;
    async function read() {
      if (reading) {
        changed = true;
        return;
      }
      reading = true;
      do {
        changed = false;
        await observe(
          afterTabWrites(account, teamId, () =>
            account.readReactionActivity(teamId),
          ),
        );
      } while (!closed && changed);
      reading = false;
    }
    retryRead.current = read;
    void read();
    // Once loaded, only catalog changes can invalidate the saved team tab.
    const stop = account.subscribeToReactionActivity((channelId) => {
      if (!channelId) void read();
      else void retryRead.current?.();
    });
    return () => {
      retryRead.current = undefined;
      closed = true;
      ++order.current;
      stop();
    };
  }, [account, teamId, observe]);

  useLayoutEffect(() => {
    const tab = pendingTab.current;
    if (!tab || !saved.membership) return;
    pendingTab.current = undefined;
    setSaved((previous) => ({ ...previous, compactTab: tab }));
    observe(writeTab(account, teamId, tab, saved.membership));
  }, [account, teamId, saved.membership, observe]);
  function select(tab: ActivityTab) {
    if (!saved.membership) {
      pendingTab.current = tab;
      if (ready) void retryRead.current?.();
      return;
    }
    setSaved((previous) => ({ ...previous, compactTab: tab }));
    observe(writeTab(account, teamId, tab, saved.membership));
  }
  return { ...saved, select, ready };
}
