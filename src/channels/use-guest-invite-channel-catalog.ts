import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { openDirectorySearch } from "./open-directory-search.ts";
import {
  useWorkspaceRead,
  type WorkspaceConnection,
} from "./use-workspace-read.ts";
import { mayKeepCache, workspaceFailure } from "./workspace-data.ts";

type Account = Pick<
  WorkspaceConnection,
  "rid" | "readGuestInviteChannelPolicies" | "searchGuestInviteChannels"
>;
type PublicChannel = Awaited<
  ReturnType<Account["searchGuestInviteChannels"]>
>[number];
type Search = ReturnType<
  typeof openDirectorySearch<
    PublicChannel & { searchRevision: number; observedAt: number }
  >
>;
const emptySearch = () => null;
const noSearch = () => () => {};

export function useGuestInviteChannelCatalog({
  account,
  teamId,
  enabled,
  online,
  searchActive,
  sessionIssue,
}: {
  account: Account;
  teamId: string;
  enabled: boolean;
  online: boolean;
  searchActive: boolean;
  sessionIssue: (reason: "session" | "unauthorized") => void;
}) {
  const channelRevision = useRef(0);
  const cachedPolicies = useMemo(() => {
    let value: {
      byId: ReadonlyMap<string, boolean>;
      startedAt: number;
      observedAt: number;
    } | null = null;
    return {
      read: async () => value,
      async refresh(signal: AbortSignal) {
        const startedAt = ++channelRevision.current;
        try {
          const next = await account.readGuestInviteChannelPolicies(
            teamId,
            signal,
          );
          signal.throwIfAborted();
          value = {
            byId: next,
            startedAt,
            observedAt: channelRevision.current,
          };
        } catch (reason) {
          if (
            !signal.aborted &&
            !mayKeepCache(workspaceFailure(reason, "network"))
          )
            value = null;
          throw reason;
        }
        return true;
      },
    };
  }, [account, teamId]);
  const policies = useWorkspaceRead(
    account,
    enabled ? `guest-channel-policies:${teamId}` : null,
    online,
    cachedPolicies.read,
    cachedPolicies.refresh,
  );
  const [query, setQuery] = useState("");
  const [model, setModel] = useState<Search | null>(null);
  useEffect(() => {
    const search = openDirectorySearch(
      {
        async searchChannelDirectory(id, query, signal) {
          // A request already in flight cannot undo a later denial.
          const searchRevision = ++channelRevision.current;
          const channels = await account.searchGuestInviteChannels(
            id,
            query,
            signal,
          );
          const observedAt = channelRevision.current;
          return channels.map((channel) => ({
            ...channel,
            searchRevision,
            observedAt,
          }));
        },
      },
      teamId,
    );
    setModel(search);
    return () => search.close();
  }, [account, teamId]);
  const search = useSyncExternalStore(
    model?.subscribe ?? noSearch,
    model?.getSnapshot ?? emptySearch,
  );
  useEffect(() => {
    if (!searchActive || !online) {
      model?.pause();
    } else if (model?.getSnapshot().query !== query.trim()) {
      model?.setQuery(query);
    } else {
      void model?.resume();
    }
  }, [model, online, query, searchActive]);
  const status = policies.state.status;
  useEffect(() => {
    for (const issue of [status, search?.status]) {
      if (issue === "session" || issue === "unauthorized") {
        sessionIssue(issue);
        break;
      }
    }
  }, [search?.status, sessionIssue, status]);
  return {
    policies,
    search,
    channelRevision,
    query,
    setQuery,
    retrySearch: () => void model?.retry(),
  };
}
