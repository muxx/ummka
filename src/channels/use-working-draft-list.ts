import {
  useCallback,
  useContext,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useSyncExternalStore,
} from "react";
import type { TeamSidebar } from "../mattermost/team-sidebar.ts";
import { ChannelEventTargetContext } from "./use-account-post-observer.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { loadingWorkingDrafts } from "./working-draft-list.ts";
import type {
  WorkingDraftFiles,
  WorkingDraftRow,
  WorkingDraftSelection,
} from "./working-draft-selection.ts";

export function useObserveWorkingDrafts(
  account: WorkspaceConnection,
  teamId: string,
  files: WorkingDraftFiles | null,
  {
    online,
    catalog,
    confirmedCatalog,
    departed,
    installation,
    recheckCatalog,
  }: {
    online: boolean;
    catalog: TeamSidebar | null;
    confirmedCatalog?: number;
    departed?: ReadonlySet<string>;
    installation?: boolean | null;
    recheckCatalog: () => void;
  },
) {
  const list = useContext(ChannelEventTargetContext)?.workingDrafts;
  const scope = useMemo(
    () => (files ? { account, teamId, files, recheckCatalog } : null),
    [account, teamId, files, recheckCatalog],
  );
  const current = useMemo(
    () => ({ online, catalog, confirmedCatalog, departed, installation }),
    [online, catalog, confirmedCatalog, departed, installation],
  );
  const availability = useEffectEvent(() => current);
  useLayoutEffect(() => {
    if (scope) return list?.open(scope, availability());
  }, [list, scope]);
  useLayoutEffect(() => {
    if (scope) list?.setAvailability(scope, current);
  }, [list, scope, current]);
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
  const prepareSelection = useCallback(
    async (
      row: WorkingDraftRow,
      signal: AbortSignal,
    ): Promise<WorkingDraftSelection> =>
      list?.prepareSelection(account, teamId, row, signal) ?? {
        kind: "cancelled",
      },
    [account, list, teamId],
  );
  return { state, reopen, prepareSelection };
}
