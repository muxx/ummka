import {
  useCallback,
  useContext,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useSyncExternalStore,
} from "react";
import type { TeamSidebar } from "../mattermost/team-sidebar.ts";
import type { ComposerFiles } from "./composer-file-workspace.ts";
import { ChannelEventTargetContext } from "./use-account-post-observer.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { loadingWorkingDrafts } from "./working-draft-list.ts";

export function useObserveWorkingDrafts(
  account: WorkspaceConnection,
  teamId: string,
  files: Pick<ComposerFiles, "readWorkingDrafts"> | null,
  online: boolean,
  catalog: TeamSidebar | null,
) {
  const list = useContext(ChannelEventTargetContext)?.workingDrafts;
  const scope = useMemo(
    () => (files ? { account, teamId, files } : null),
    [account, teamId, files],
  );
  const availability = useEffectEvent(() => ({ online, catalog }));
  useLayoutEffect(() => {
    if (scope) return list?.open(scope, availability());
  }, [list, scope]);
  useLayoutEffect(() => {
    if (scope) list?.setAvailability(scope, { online, catalog });
  }, [list, scope, online, catalog]);
}

const ignoreSubscription = () => () => {};

export function useWorkingDraftList(
  account: WorkspaceConnection,
  teamId: string,
) {
  const list = useContext(ChannelEventTargetContext)?.workingDrafts;
  const read = () => list?.getSnapshot(account, teamId) ?? loadingWorkingDrafts;
  const state = useSyncExternalStore(
    list?.subscribe ?? ignoreSubscription,
    read,
  );
  const reopen = useCallback(
    () => list?.reopen(account, teamId),
    [account, list, teamId],
  );
  return { state, reopen };
}
