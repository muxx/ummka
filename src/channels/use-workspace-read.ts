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
import {
  observeWorkspaceRead,
  type WorkspaceRead,
  workspaceFailure,
} from "./workspace-data.ts";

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

type AccountSettings = Awaited<
  ReturnType<WorkspaceConnection["readWorkspaceSettings"]>
>;
type PolicyConnection = Pick<
  WorkspaceConnection,
  | "readWorkspaceSettings"
  | "refreshWorkspaceServerPolicy"
  | "subscribeToWorkspacePreferences"
>;
type PolicyState = WorkspaceRead<AccountSettings> & { userReadFailed: boolean };
const initialPolicy: PolicyState = {
  value: null,
  status: "loading",
  userReadFailed: false,
};
type PolicyDenial = "forbidden" | "unauthorized" | "session";
function policyDenied(status: PolicyState["status"]): status is PolicyDenial {
  return (
    status === "forbidden" || status === "unauthorized" || status === "session"
  );
}

export function useAccountPolicy(
  connection: PolicyConnection | null,
  online: boolean,
) {
  const [attempt, setAttempt] = useState(0);
  const request = useMemo(
    () => ({ connection, online, attempt }),
    [connection, online, attempt],
  );
  const [result, setResult] = useState<{
    request: typeof request;
    state: PolicyState;
  } | null>(null);
  const preferences = useRef<{
    connection: PolicyConnection;
    reload: () => void;
  } | null>(null);
  useEffect(() => {
    const { connection, online } = request;
    if (!connection) return;
    const account = connection;
    const controller = new AbortController();
    const { signal } = controller;
    let issued = 0;
    let latestOutcome = 0;
    let accepted: {
      ticket: number;
      value: AccountSettings | null;
      denial?: PolicyDenial;
    } = { ticket: 0, value: null };
    function update(patch: Partial<PolicyState>) {
      setResult((previous) => {
        if (signal.aborted) return previous;
        let state = initialPolicy;
        if (previous?.request.connection === account) {
          state =
            previous.request === request
              ? previous.state
              : {
                  ...previous.state,
                  value: policyDenied(previous.state.status)
                    ? null
                    : previous.state.value,
                  status: "refreshing",
                };
        }
        return { request, state: { ...state, ...patch } };
      });
    }
    // A storage error can be newer than the most recent usable snapshot.
    function recordRead(
      ticket: number,
      userReadFailed: boolean,
      patch: { value?: AccountSettings | null; status?: PolicyDenial } = {},
    ) {
      const latest = ticket >= latestOutcome;
      if (latest) latestOutcome = ticket;
      if (patch.value !== undefined || latest)
        update({
          ...patch,
          ...(latest && { userReadFailed }),
        });
    }
    async function read(fromPreferences = false) {
      const ticket = ++issued;
      try {
        const value = await account.readWorkspaceSettings();
        if (signal.aborted) return null;
        if (ticket < accepted.ticket) return accepted.value;
        accepted = { ticket, value };
        recordRead(ticket, false, { value });
        return value;
      } catch (error) {
        if (signal.aborted) return null;
        if (ticket < accepted.ticket) return accepted.value;
        const failure = workspaceFailure(error, "storage");
        if (policyDenied(failure)) {
          accepted = { ticket, value: null, denial: failure };
          recordRead(ticket, false, { value: null, status: failure });
        } else recordRead(ticket, failure === "storage");
        if (!fromPreferences) throw error;
        return null;
      }
    }
    const reload = () => void read(true);
    preferences.current = { connection: account, reload };
    const unsubscribe = account.subscribeToWorkspacePreferences(reload);
    void observeWorkspaceRead({
      signal,
      online,
      read,
      refresh: (active) => account.refreshWorkspaceServerPolicy(active),
      publish: ({ status }) =>
        update({
          status: policyDenied(status) ? status : (accepted.denial ?? status),
        }),
    });
    return () => {
      controller.abort();
      preferences.current = null;
      unsubscribe();
    };
  }, [request]);
  const reloadUser = useCallback(() => {
    const active = preferences.current;
    if (active?.connection === connection) active.reload();
  }, [connection]);
  const retry = useCallback(() => setAttempt((value) => value + 1), []);
  const scoped = result?.request.connection === connection ? result : null;
  const state = scoped?.state ?? initialPolicy;
  const allowed = policyDenied(state.status) ? null : state.value;
  const server = useMemo(() => {
    const { server, syncedDraftsAllowed } = allowed ?? {};
    return server && syncedDraftsAllowed !== undefined
      ? { ...server, syncedDraftsAllowed }
      : (server ?? null);
  }, [allowed]);
  return {
    server: {
      value: server,
      status:
        scoped && scoped.request !== request
          ? ("refreshing" as const)
          : state.status,
    },
    user: state.value?.preferences ?? null,
    userReadFailed: state.userReadFailed,
    reloadUser,
    retry,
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
