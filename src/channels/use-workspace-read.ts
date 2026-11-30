import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { JoinedTeam } from "../mattermost/joined-teams.ts";
import type { openAccountRestConnection } from "../mattermost/native-rest.ts";
import type { SidebarPreferences } from "../mattermost/workspace-preferences.ts";
import { observeWorkspaceRead, type WorkspaceRead } from "./workspace-data.ts";

export type WorkspaceConnection = Awaited<
  ReturnType<typeof openAccountRestConnection>
>;
function listenNetwork(listener: () => void) {
  window.addEventListener("online", listener);
  window.addEventListener("offline", listener);
  return () => {
    window.removeEventListener("online", listener);
    window.removeEventListener("offline", listener);
  };
}
export function useDeviceOnline() {
  return useSyncExternalStore(listenNetwork, () => navigator.onLine);
}

export function useWorkspaceRead<T, Confirmation>(
  scope: string | null,
  online: boolean,
  read: () => Promise<T | null>,
  refresh: (signal: AbortSignal) => Promise<Confirmation>,
) {
  const [attempt, setAttempt] = useState(0);
  const request = useMemo(
    () => ({ scope, online, attempt }),
    [scope, online, attempt],
  );
  const observer = useRef<{
    request: typeof request;
    controller: AbortController;
  } | null>(null);
  const [result, setResult] = useState<{
    request: typeof request;
    state: WorkspaceRead<T>;
    confirmation?: Confirmation;
  } | null>(null);
  useEffect(() => {
    if (request.scope === null) return;
    const controller = new AbortController();
    observer.current = { request, controller };
    void observeWorkspaceRead({
      signal: controller.signal,
      online: request.online,
      read,
      refresh,
      publish: (state, confirmation) =>
        setResult({ request, state, confirmation }),
    });
    return () => {
      controller.abort();
      observer.current = null;
    };
  }, [request, read, refresh]);
  // Reuse a fresh snapshot stored by another request for this workspace. The
  // ordinary observer may still be reading a snapshot from before that write.
  const replace = useCallback(
    (state: WorkspaceRead<T>) => {
      const active = observer.current;
      if (!active || active.request !== request) return;
      active.controller.abort();
      setResult({
        request,
        state,
      });
    },
    [request],
  );
  const publish = useCallback(
    (value: T) => replace({ value, status: "ready" }),
    [replace],
  );
  const deny = useCallback(
    () => replace({ value: null, status: "forbidden" }),
    [replace],
  );
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  const scoped = result?.request.scope === scope ? result : null;
  const current = scoped?.request === request ? scoped : null;
  const state: WorkspaceRead<T> =
    current?.state ??
    (scoped
      ? { ...scoped.state, status: "refreshing" }
      : { value: null, status: "loading" });
  return { state, confirmation: current?.confirmation, retry, publish, deny };
}

export function useAccountPolicy(
  connection: WorkspaceConnection | null,
  online: boolean,
) {
  const scope = connection ? String(connection.rid) : null;
  const loadServer = useCallback(async () => {
    if (!connection) return null;
    const { server, syncedDraftsAllowed } =
      await connection.readWorkspaceSettings();
    return server && syncedDraftsAllowed !== undefined
      ? { ...server, syncedDraftsAllowed }
      : server;
  }, [connection]);
  const refreshServer = useCallback(
    (signal: AbortSignal) =>
      connection
        ? connection.refreshWorkspaceServerPolicy(signal)
        : Promise.resolve(false),
    [connection],
  );
  const server = useWorkspaceRead(scope, online, loadServer, refreshServer);
  const readUser = useCallback(
    async () =>
      connection
        ? (await connection.readWorkspaceSettings()).preferences
        : null,
    [connection],
  );
  const user = useWorkspaceRead<SidebarPreferences, void>(
    scope,
    false,
    readUser,
    noRefresh,
  );
  const reloadUser = user.retry;
  useEffect(
    () => connection?.subscribeToWorkspacePreferences(reloadUser),
    [connection, reloadUser],
  );
  return {
    server: server.state,
    user: user.state.value,
    userReadFailed: user.state.status === "storage",
    reloadUser,
    retry: () => {
      server.retry();
      user.retry();
    },
  };
}

export function useTeamRoles(
  connection: Pick<
    WorkspaceConnection,
    "rid" | "readSavedTeamRoles" | "refreshTeamRoles"
  >,
  team: JoinedTeam,
  refreshDirectoryComplete: boolean,
) {
  const read = useCallback(
    () => connection.readSavedTeamRoles(team.id),
    [connection, team.id],
  );
  const refresh = useCallback(
    (signal: AbortSignal) => connection.refreshTeamRoles(team.id, signal),
    [connection, team.id],
  );
  return useWorkspaceRead(
    JSON.stringify([connection.rid, team.id, team.roles]),
    refreshDirectoryComplete,
    read,
    refresh,
  );
}

async function noRefresh() {}
