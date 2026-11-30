import {
  useCallback,
  useContext,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useSyncExternalStore,
} from "react";
import type { TeamWorkspace } from "../entry/AccountTeamWindow.tsx";
import { closedSchedule, loadingSchedule } from "./scheduled-post-list.ts";
import { ChannelEventTargetContext } from "./use-account-post-observer.ts";

const emptySnapshot = () => undefined;
const ignoreSubscription = () => () => {};

export function useScheduledPostList(
  {
    connection,
    online,
    policy,
    team,
  }: Pick<TeamWorkspace, "connection" | "online" | "policy" | "team">,
  open: boolean,
) {
  const list = useContext(ChannelEventTargetContext)?.scheduledPosts;
  const enabled = open && policy.server.value?.scheduledPostsEnabled === true;
  const scope = useMemo(
    () => (enabled ? { account: connection, teamId: team.id } : null),
    [enabled, connection, team.id],
  );
  const openingOnline = useEffectEvent(() => online);
  useLayoutEffect(() => {
    if (scope) return list?.open(scope, openingOnline());
  }, [list, scope]);
  useLayoutEffect(() => {
    if (scope) list?.setOnline(scope, online);
  }, [list, scope, online]);
  const snapshot = useSyncExternalStore(
    list?.subscribe ?? ignoreSubscription,
    list?.getSnapshot ?? emptySnapshot,
  );
  const retained = scope && list?.retainedFor(scope);
  const state =
    !list || !scope
      ? closedSchedule
      : snapshot?.scope === scope
        ? snapshot.state
        : retained
          ? ({
              ...retained,
              status: online ? "refreshing" : "offline",
            } as const)
          : loadingSchedule;
  const retry = useCallback(() => {
    if (scope) list?.retry(scope);
  }, [list, scope]);
  return { state, retry };
}
