import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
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
type Search = ReturnType<typeof openDirectorySearch<PublicChannel>>;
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
  const cachedPolicies = useMemo(() => {
    let value: ReadonlyMap<string, boolean> | null = null;
    return {
      read: async () => value,
      async refresh(signal: AbortSignal) {
        try {
          const next = await account.readGuestInviteChannelPolicies(
            teamId,
            signal,
          );
          signal.throwIfAborted();
          value = next;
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
  const [blockedPublic, setBlockedPublic] = useState(() => new Set<string>());
  useEffect(() => {
    const search = openDirectorySearch(
      { searchChannelDirectory: account.searchGuestInviteChannels },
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
  useEffect(() => {
    if (search?.status !== "ready") return;
    setBlockedPublic((previous) => {
      const next = new Set(previous);
      for (const { id, membershipGoverned } of search.items) {
        if (membershipGoverned) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }, [search]);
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
    query,
    setQuery,
    retrySearch: () => void model?.retry(),
    blockedPublic,
    blockPublic: (ids: readonly string[]) =>
      setBlockedPublic((previous) => new Set([...previous, ...ids])),
  };
}
