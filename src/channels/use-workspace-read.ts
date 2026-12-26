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

type AccessLoss = "forbidden" | "unauthorized" | "session";
function createAccess() {
  let denied: AccessLoss | null = null;
  const listeners = new Set<() => void>();
  return {
    revision: 0,
    snapshot: () => denied,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    observe(next: AccessLoss | null) {
      if (next) this.revision++;
      if (next === denied) return;
      denied = next;
      for (const listener of listeners) listener();
    },
  };
}
const accountAccess = new WeakMap<
  Pick<WorkspaceConnection, "rid">,
  Map<string | null, ReturnType<typeof createAccess>>
>();
function workspaceAccess(
  account: Pick<WorkspaceConnection, "rid">,
  scope: string | null,
) {
  let scopes = accountAccess.get(account);
  if (!scopes) {
    scopes = new Map();
    accountAccess.set(account, scopes);
  }
  let access = scopes.get(scope);
  if (!access) {
    access = createAccess();
    scopes.set(scope, access);
  }
  return access;
}
export function useWorkspaceRead<T, Confirmation>(
  account: Pick<WorkspaceConnection, "rid">,
  scope: string | null,
  online: boolean,
  read: () => Promise<T | null>,
  refresh: (signal: AbortSignal) => Promise<Confirmation>,
  { retainOnStorageFailure = false }: { retainOnStorageFailure?: boolean } = {},
) {
  const access = useMemo(
    () => workspaceAccess(account, scope),
    [account, scope],
  );
  const denied = useSyncExternalStore(access.subscribe, access.snapshot);
  const [attempt, setAttempt] = useState(0);
  const request = useMemo(
    () => ({ access, scope, online, attempt }),
    [access, scope, online, attempt],
  );
  const observer = useRef<{
    request: typeof request;
    controller: AbortController;
  } | null>(null);
  const [result, setResult] = useState<{
    request: typeof request;
    revision: number;
    state: WorkspaceRead<T>;
    storageFallback: T | null;
    confirmation?: Confirmation;
  } | null>(null);
  const record = useCallback(
    (
      state: WorkspaceRead<T>,
      confirmed: boolean,
      confirmation?: Confirmation,
    ) => {
      if (
        state.status === "forbidden" ||
        state.status === "unauthorized" ||
        state.status === "session"
      ) {
        access.observe(state.status);
      } else if (confirmed && state.status === "ready") {
        access.observe(null);
      }
      const revision = access.revision;
      const retain =
        retainOnStorageFailure &&
        state.status === "storage" &&
        state.value === null &&
        !access.snapshot();
      // A failed device read is not an empty catalog. Never inherit a
      // confirmation or cross a connection, team or access boundary.
      setResult((previous) => ({
        request,
        revision,
        state,
        storageFallback:
          retain &&
          previous?.request.access === access &&
          previous.revision === revision
            ? (previous.state.value ?? previous.storageFallback)
            : null,
        confirmation,
      }));
    },
    [access, request, retainOnStorageFailure],
  );
  useEffect(() => {
    if (request.scope === null) return;
    const controller = new AbortController();
    observer.current = { request, controller };
    const revision = access.revision;
    void observeWorkspaceRead({
      signal: controller.signal,
      online: request.online,
      read,
      refresh,
      publish: (state, confirmation) => {
        if (revision === access.revision)
          record(state, Boolean(confirmation), confirmation);
      },
    });
    return () => {
      controller.abort();
      observer.current = null;
    };
  }, [request, read, refresh, record, access]);
  // Reuse a fresh snapshot stored by another request for this workspace. The
  // ordinary observer may still be reading a snapshot from before that write.
  const publish = useCallback(
    (value: T, confirmation?: Confirmation) => {
      const active = observer.current;
      if (!active || active.request !== request) return;
      active.controller.abort();
      record({ value, status: "ready" }, true, confirmation);
    },
    [request, record],
  );
  const deny = useCallback(() => {
    // An account-owned verification can finish after its original team unmounts.
    access.observe("forbidden");
    const active = observer.current;
    if (active?.request === request) active.controller.abort();
  }, [access, request]);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  const scoped =
    result?.request.access === access && result.revision === access.revision
      ? result
      : null;
  const current = scoped?.request === request ? scoped : null;
  const state: WorkspaceRead<T> = denied
    ? { value: null, status: denied }
    : (current?.state ??
      (scoped
        ? { ...scoped.state, status: "refreshing" }
        : { value: null, status: "loading" }));
  return {
    state,
    // Display only. Never supply the fallback to mutation or permission checks.
    storageFallback: denied ? null : (scoped?.storageFallback ?? null),
    confirmation: denied ? undefined : current?.confirmation,
    retry,
    publish,
    deny,
    access,
  };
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
type PolicyState = {
  value: AccountSettings | null;
  status: WorkspaceRead<AccountSettings>["status"] | "unconfirmed";
  userReadFailed: boolean;
  confirmedServerPolicy?: object;
};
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
    reload: () => Promise<AccountSettings | null>;
  } | null>(null);
  useEffect(() => {
    const { connection, online } = request;
    if (!connection) return;
    const account = connection;
    const controller = new AbortController();
    const { signal } = controller;
    let issued = 0;
    let localRead: "pending" | "ready" | "storage" = "pending";
    let observedRead: number | undefined;
    let confirmation: { through: number } | undefined;
    let observationStatus: WorkspaceRead<AccountSettings>["status"] = "loading";
    let sessionLoss: "session" | "unauthorized" | undefined;
    let accepted: {
      ticket: number;
      value: AccountSettings | null;
      denial?: "forbidden";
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
    function policyStatus(): PolicyState["status"] {
      if (sessionLoss) return sessionLoss;
      if (policyDenied(observationStatus)) return observationStatus;
      if (accepted.denial) return accepted.denial;
      // Only a snapshot read after the signed result can confirm this policy.
      // A newer read can report a storage issue while that snapshot stays usable.
      if (confirmation && accepted.ticket > confirmation.through)
        return "ready";
      if (observationStatus === "ready") return "unconfirmed";
      if (observationStatus === "storage") {
        // A new local attempt owns the read error. A failed signed refresh
        // has no local read ticket and still requires its own retry.
        if (observedRead !== undefined && observedRead < issued) {
          if (localRead === "pending") return "refreshing";
          if (localRead === "ready") return online ? "unconfirmed" : "offline";
        }
        if (!online && accepted.value) return "offline";
      }
      return observationStatus;
    }
    function retireIfNeeded(status: PolicyState["status"]) {
      if (status !== "session" && status !== "unauthorized") return false;
      sessionLoss ??= status;
      update({ value: null, status: sessionLoss, userReadFailed: false });
      return true;
    }
    // A storage error can be newer than the most recent usable snapshot.
    function recordRead(
      ticket: number,
      userReadFailed: boolean,
      patch: { value?: AccountSettings | null } = {},
    ) {
      const latest = ticket === issued;
      if (latest) localRead = userReadFailed ? "storage" : "ready";
      if (patch.value !== undefined || latest) {
        const status = policyStatus();
        update({
          ...patch,
          status,
          ...(status === "ready" && { confirmedServerPolicy: confirmation }),
          ...(latest && { userReadFailed }),
        });
      }
    }
    async function read(fromPreferences = false) {
      if (signal.aborted || sessionLoss) return null;
      const ticket = ++issued;
      if (!fromPreferences) observedRead = ticket;
      const clearPreviousError =
        localRead === "storage" || observationStatus === "storage";
      localRead = "pending";
      if (clearPreviousError)
        update({ status: policyStatus(), userReadFailed: false });
      try {
        let value = await account.readWorkspaceSettings();
        if (signal.aborted || sessionLoss) return null;
        if (ticket < accepted.ticket) return accepted.value;
        const previousServer = accepted.value?.server;
        // The native read returns the same serialized policy alongside new
        // preferences. Reuse its identity within this signed observation.
        if (
          value?.server &&
          previousServer &&
          value.server !== previousServer &&
          JSON.stringify(value.server) === JSON.stringify(previousServer)
        )
          value = { ...value, server: previousServer };
        accepted = { ticket, value };
        recordRead(ticket, false, { value });
        return value;
      } catch (error) {
        if (signal.aborted || sessionLoss) return null;
        const failure = workspaceFailure(error, "storage");
        if (retireIfNeeded(failure)) {
          if (!fromPreferences) throw error;
          return null;
        }
        if (ticket < accepted.ticket) return accepted.value;
        if (failure === "forbidden") {
          accepted = { ticket, value: null, denial: failure };
          recordRead(ticket, false, { value: null });
        } else recordRead(ticket, failure === "storage");
        if (!fromPreferences) throw error;
        return null;
      }
    }
    const reload = () => read(true);
    preferences.current = { connection: account, reload };
    const unsubscribe = account.subscribeToWorkspacePreferences(() => {
      void reload();
    });
    void observeWorkspaceRead({
      signal,
      online,
      read,
      refresh: async (active) => {
        observedRead = undefined;
        if (
          !sessionLoss &&
          (await account.refreshWorkspaceServerPolicy(active))
        )
          confirmation = { through: issued };
      },
      publish: ({ status }) => {
        observationStatus = status;
        if (!retireIfNeeded(status)) update({ status: policyStatus() });
      },
    });
    return () => {
      controller.abort();
      preferences.current = null;
      unsubscribe();
    };
  }, [request]);
  const reloadUser = useCallback(() => {
    const active = preferences.current;
    return active?.connection === connection
      ? active.reload()
      : Promise.resolve(null);
  }, [connection]);
  const retry = useCallback(() => setAttempt((value) => value + 1), []);
  const disableCustomStatuses = useCallback(() => {
    setResult((previous) => {
      if (!previous || previous.request.connection !== connection)
        return previous;
      const { state } = previous;
      const value = state.value;
      if (!value?.server) return previous;
      return {
        ...previous,
        state: {
          ...state,
          value: {
            ...value,
            server: { ...value.server, customUserStatusesEnabled: false },
          },
        },
      };
    });
    retry();
  }, [connection, retry]);
  const scoped = result?.request.connection === connection ? result : null;
  const isPreviousResult = scoped !== null && scoped.request !== request;
  const state = scoped?.state ?? initialPolicy;
  const allowed = policyDenied(state.status) ? null : state.value;
  const { server: savedServer, syncedDraftsAllowed } = allowed ?? {};
  const serverStatus = isPreviousResult ? "refreshing" : state.status;
  const serverValue = useMemo(
    () =>
      savedServer && syncedDraftsAllowed !== undefined
        ? { ...savedServer, syncedDraftsAllowed }
        : (savedServer ?? null),
    [savedServer, syncedDraftsAllowed],
  );
  const server = useMemo(
    () => ({ value: serverValue, status: serverStatus }),
    [serverValue, serverStatus],
  );
  return {
    server,
    ...(state.confirmedServerPolicy && {
      confirmedServerPolicy: state.confirmedServerPolicy,
    }),
    user: state.value?.preferences ?? null,
    userReadFailed: !isPreviousResult && state.userReadFailed,
    reloadUser,
    disableCustomStatuses,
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
    connection,
    JSON.stringify([connection.rid, team.id, team.roles]),
    refreshDirectoryComplete,
    read,
    refresh,
  );
}
