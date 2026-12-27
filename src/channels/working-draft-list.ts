import type { TeamSidebar } from "../mattermost/team-sidebar.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import {
  prepareWorkingDraftSelection,
  type WorkingDraftFiles,
  type WorkingDraftRow,
  type WorkingDraftSelection,
} from "./working-draft-selection.ts";
import { type WorkspaceRead, workspaceFailure } from "./workspace-data.ts";

type Account = Pick<
  WorkspaceConnection,
  "lifetime" | "refreshStoredSyncedDrafts" | "subscribeToDraftChanges"
>;
type Drafts = Awaited<ReturnType<WorkingDraftFiles["readWorkingDrafts"]>>;
type Scope = {
  account: Account;
  teamId: string;
  files: WorkingDraftFiles;
  recheckCatalog: () => void;
};
export type DraftListAvailability = {
  online: boolean;
  catalog: TeamSidebar | null;
  catalogStatus?: WorkspaceRead<TeamSidebar>["status"];
  confirmedCatalog?: number;
  departed?: ReadonlySet<string>;
  installation?: boolean | null;
};
type Status =
  | "loading"
  | "refreshing"
  | "ready"
  | "offline"
  | "policyUnavailable"
  | "forbidden"
  | "failed";
type Snapshot = {
  value: Drafts | null;
  status: Status;
  failure?: {
    local: boolean;
    sync: boolean;
    busy: boolean;
    offline?: true;
    syncPaused?: true;
  };
};
type Refresh = "workspace" | "signed";

export const loadingWorkingDrafts: Snapshot = {
  value: null,
  status: "loading",
};

type OpenList = {
  scope: Scope;
  availability: DraftListAvailability;
  settledInstallation: DraftListAvailability["installation"];
  value: Drafts | null;
  serverState?: Drafts["server"]["kind"];
  reading: boolean;
  readNeeded: boolean;
  refreshNeeded?: Refresh;
  readFailed: boolean;
  syncFailed: boolean;
  applyingSync: boolean;
  catalogRetry?: "shared" | "requested";
  unsubscribe?: () => void;
  selection?: {
    controller: AbortController;
    channelId: string;
    listed: boolean;
  };
};

type RefreshRequest = {
  list: OpenList;
  controller: AbortController;
  refused?: true;
};

function hasChannel(catalog: TeamSidebar | null, channelId: string) {
  return Boolean(
    catalog?.data.channels.some(
      ({ id, deleteAt }) => id === channelId && !deleteAt,
    ),
  );
}

/** A Channels window keeps this observation open even when only the badge is visible. */
export function createWorkingDraftList(
  sessionIssue: (issue: "session" | "unauthorized") => void,
) {
  let active: OpenList | undefined;
  let observation:
    | {
        account: Account;
        channels: Map<string, number>;
        teams: Map<string, number>;
      }
    | undefined;
  let catalogOrder = 0;
  let signedCatalog: { signal: AbortSignal; order: number } | undefined;
  let request: RefreshRequest | undefined;
  let snapshot: Snapshot | undefined;
  const listeners = new Set<() => void>();

  function notify() {
    for (const listener of listeners) listener();
  }

  function channelDenied(list: OpenList, id: string) {
    return observation?.channels.has(id) || list.availability.departed?.has(id);
  }

  function publish(list: OpenList) {
    if (active !== list) return;
    if (observation?.teams.has(list.scope.teamId)) {
      list.selection?.controller.abort();
      snapshot = { value: null, status: "forbidden" };
      notify();
      return;
    }
    const drafts = list.value;
    const visible =
      observation?.channels.size || list.availability.departed?.size
        ? drafts?.drafts.filter((row) => !channelDenied(list, row.channelId))
        : drafts?.drafts;
    const value =
      drafts && visible && (drafts.server.kind !== "unloaded" || visible.length)
        ? { ...drafts, drafts: visible }
        : null;
    // After sync succeeds the remaining read is local, even on disconnect.
    const { applyingSync } = list;
    const sync = applyingSync || (list.syncFailed && list.availability.online);
    let status: Status;
    if (list.readFailed || sync) status = "failed";
    else if (!list.availability.online) status = "offline";
    else if (
      list.refreshNeeded === "workspace" &&
      list.availability.installation === null
    )
      status = "policyUnavailable";
    else if (value === null) status = "loading";
    else if (list.reading || request?.list === list || list.refreshNeeded)
      status = "refreshing";
    else status = "ready";
    snapshot = { value, status };
    if (status === "failed" && value?.drafts.length) {
      snapshot.failure = {
        local: list.readFailed,
        sync,
        ...(!list.availability.online && { offline: true }),
        // A hidden network failure is not a completed check.
        ...(list.syncFailed && !sync && { syncPaused: true }),
        busy:
          (list.readFailed && list.reading) ||
          (sync &&
            (request?.list === list ||
              applyingSync ||
              (list.refreshNeeded === "signed" &&
                !list.availability.catalog &&
                catalogPending(list.availability.catalogStatus)))),
      };
    }
    notify();
  }

  function stop(list: OpenList) {
    if (active !== list) return;
    active = undefined;
    snapshot = undefined;
    list.selection?.controller.abort();
    if (request?.list === list) request.controller.abort();
    list.unsubscribe?.();
    notify();
  }

  function fail(list: OpenList, source: "storage" | "network", error: unknown) {
    if (active !== list) return;
    const issue = workspaceFailure(error, source);
    if (issue === "session" || issue === "unauthorized") {
      stop(list);
      sessionIssue(issue);
      return;
    }
    if (source === "storage") list.readFailed = true;
    else list.syncFailed = true;
    if (issue === "forbidden") list.value = null;
    // Both callers publish after clearing the pending read in finally.
  }

  function applyDrafts(list: OpenList, drafts: Drafts) {
    list.serverState ??= drafts.server.kind;
    const team = list.scope.teamId;
    const teams = observation?.teams;
    const denied = teams?.get(team);
    if (drafts.server.kind === "forbidden") {
      if (denied === undefined) {
        teams?.set(team, catalogOrder);
        list.serverState = "forbidden";
      }
      list.value = null;
    } else {
      const confirmed = list.availability.confirmedCatalog ?? 0;
      if (denied !== undefined && confirmed > denied) teams?.delete(team);
      list.value = drafts;
    }
  }

  async function read(list: OpenList) {
    list.reading = true;
    const { files, teamId } = list.scope;
    try {
      while (active === list && list.readNeeded) {
        list.readNeeded = false;
        try {
          const drafts = await files.readWorkingDrafts(teamId);
          if (active !== list || list.readNeeded) continue;
          applyDrafts(list, drafts);
          list.readFailed = false;
        } catch (error) {
          if (!list.readNeeded) fail(list, "storage", error);
        }
      }
    } finally {
      list.reading = false;
      list.applyingSync = false;
      publish(list);
    }
  }

  function readAgain(list: OpenList) {
    list.readNeeded = true;
    if (list.reading) return;
    void read(list);
    if (list.readFailed) publish(list);
  }

  async function refresh(attempt: RefreshRequest, installation?: boolean) {
    const {
      list,
      controller: { signal },
    } = attempt;
    const { account, teamId } = list.scope;
    try {
      // Publication precedes release of the native ticket. A disconnect can
      // cancel that wait, but the committed snapshot already needs a reread.
      let checked = false;
      function readCheckedSnapshot() {
        if (checked || active !== list || signal.aborted) return;
        checked = true;
        // A later signed request can fail while SQLite still reads this
        // publication. Finishing one must not clear the other.
        list.applyingSync =
          (list.syncFailed || list.applyingSync) && !!list.value?.drafts.length;
        list.syncFailed = false;
        readAgain(list);
      }
      const applied = await account.refreshStoredSyncedDrafts(teamId, signal, {
        superseded: readCheckedSnapshot,
        installation,
        published(kind) {
          if (active !== list || signal.aborted) return;
          list.serverState = kind;
          if (kind !== "forbidden") return readCheckedSnapshot();
          attempt.refused = true;
          observation?.teams.set(teamId, catalogOrder);
          list.value = null;
          publish(list);
        },
      });
      if (checked || active !== list || signal.aborted) return;
      if (applied) readCheckedSnapshot();
      // No ticket means the signed check never started. Preserve its failure.
      else readAgain(list);
    } catch (error) {
      if (!signal.aborted) fail(list, "network", error);
    } finally {
      request = undefined;
      if (active === list) publish(list);
      startRefresh();
    }
  }

  function startRefresh() {
    const list = active;
    if (
      !list?.refreshNeeded ||
      request ||
      !list.availability.online ||
      !list.availability.catalog
    )
      return;
    const refreshMode = list.refreshNeeded;
    const installation = list.availability.installation;
    if (refreshMode === "workspace" && installation == null) return;
    list.refreshNeeded = undefined;
    const attempt = { list, controller: new AbortController() };
    request = attempt;
    publish(list);
    void refresh(
      attempt,
      refreshMode === "workspace" ? (installation ?? undefined) : undefined,
    );
  }

  function refreshAgain(list: OpenList, mode: Refresh) {
    if (list.refreshNeeded !== "signed") list.refreshNeeded = mode;
    startRefresh();
  }

  function updateCatalogTrust(list: OpenList) {
    const { catalog, confirmedCatalog } = list.availability;
    if (!catalog || confirmedCatalog === undefined) return;
    const { channels, teams } = observation ?? {};
    if (channels?.size)
      for (const channel of catalog.data.channels) {
        const blocked = channels.get(channel.id);
        if (
          blocked !== undefined &&
          confirmedCatalog > blocked &&
          !channel.deleteAt
        )
          channels.delete(channel.id);
      }
    const denied = teams?.get(list.scope.teamId);
    // A denied refresh can still be releasing its ticket. An ongoing refresh
    // that has not published a denial already owns the server check.
    if (
      denied !== undefined &&
      confirmedCatalog > denied &&
      list.serverState === "forbidden" &&
      (request?.list !== list || request.refused)
    )
      refreshAgain(list, "workspace");
  }

  function accessUnresolved(list: OpenList) {
    return (
      observation?.teams.has(list.scope.teamId) || !!observation?.channels.size
    );
  }

  function recheckAccess(list: OpenList) {
    if (accessUnresolved(list)) list.scope.recheckCatalog();
  }

  function catalogPending(status: DraftListAvailability["catalogStatus"]) {
    return status === "loading" || status === "refreshing";
  }

  function retryCatalog(list: OpenList, needsSync: boolean) {
    const { online, catalog, catalogStatus } = list.availability;
    if (!online || list.catalogRetry === "requested") return;
    if (catalogPending(catalogStatus)) {
      // Share a check that can cover this departure, including its storage
      // preflight. Only a newer departure needs a replacement immediately.
      const attempt = signedCatalog;
      const outdated =
        attempt &&
        !attempt.signal.aborted &&
        observation &&
        Array.from(observation.channels.values()).some(
          (departure) => departure >= attempt.order,
        );
      if (!outdated) {
        if (accessUnresolved(list)) list.catalogRetry = "shared";
        return;
      }
    } else if (!(needsSync && !catalog) && !accessUnresolved(list)) return;
    // Two activations may arrive before the workspace publishes pending.
    list.catalogRetry = "requested";
    list.scope.recheckCatalog();
  }

  function selected(account: Account, teamId: string) {
    return active?.scope.account === account && active.scope.teamId === teamId
      ? active
      : undefined;
  }

  return {
    beginCatalogRead(signal?: AbortSignal) {
      const order = ++catalogOrder;
      if (signal) {
        signedCatalog = { signal, order };
        if (active?.catalogRetry === "requested")
          active.catalogRetry = undefined;
      }
      return order;
    },
    open(scope: Scope, availability: DraftListAvailability) {
      if (active) stop(active);
      const { account } = scope;
      if (account.lifetime.aborted) return;
      if (observation?.account !== scope.account)
        observation = {
          account: scope.account,
          teams: new Map(),
          channels: new Map(),
        };
      const list: OpenList = {
        scope,
        availability,
        settledInstallation: availability.installation,
        value: null,
        reading: false,
        readNeeded: false,
        refreshNeeded: availability.online ? "workspace" : undefined,
        readFailed: false,
        syncFailed: false,
        applyingSync: false,
      };
      active = list;
      const unsubscribe = account.subscribeToDraftChanges(() =>
        readAgain(list),
      );
      const closed = () => {
        observation = undefined;
        stop(list);
      };
      account.lifetime.addEventListener("abort", closed, { once: true });
      list.unsubscribe = () => {
        unsubscribe();
        account.lifetime.removeEventListener("abort", closed);
      };
      updateCatalogTrust(list);
      publish(list);
      readAgain(list);
      startRefresh();
      return () => stop(list);
    },
    setAvailability(scope: Scope, availability: DraftListAvailability) {
      const list = active;
      if (list?.scope !== scope) return;
      const previous = list.availability;
      list.availability = availability;
      const shared = list.catalogRetry === "shared";
      if (
        !availability.online ||
        !shared ||
        !catalogPending(availability.catalogStatus)
      )
        list.catalogRetry = undefined;
      if (
        previous.departed !== availability.departed &&
        (previous.departed?.size || availability.departed?.size)
      ) {
        if (list.selection && channelDenied(list, list.selection.channelId))
          list.selection.controller.abort();
        publish(list);
      }
      if (previous.catalog !== availability.catalog) readAgain(list);
      // A manual sync retry can be waiting solely on the catalog read.
      if (
        (list.syncFailed || list.applyingSync) &&
        !availability.catalog &&
        previous.catalogStatus !== availability.catalogStatus
      )
        publish(list);
      if (previous.confirmedCatalog !== availability.confirmedCatalog) {
        const { selection } = list;
        if (
          selection &&
          availability.confirmedCatalog !== undefined &&
          availability.catalog
        ) {
          const listed = hasChannel(availability.catalog, selection.channelId);
          // A D/G draft may be visible through a channel saved with another team.
          // Only a previously known channel disappearing is a local revocation.
          if (selection.listed && !listed) selection.controller.abort();
          selection.listed = listed;
        }
        updateCatalogTrust(list);
        readAgain(list);
      }
      if (previous.online !== availability.online) {
        if (availability.online) list.refreshNeeded ??= "workspace";
        else if (request?.list === list) request.controller.abort();
        publish(list);
      }
      // A storage failure can precede the signed read. Retry once while
      // access is unresolved. A failure of our own retry cannot loop.
      if (shared && availability.catalogStatus === "storage")
        retryCatalog(list, false);
      const installation = availability.installation;
      if (
        installation !== undefined &&
        installation !== list.settledInstallation
      ) {
        list.settledInstallation = installation;
        if (installation === false) list.selection?.controller.abort();
        list.refreshNeeded ??= "workspace";
        if (installation === null) publish(list);
      }
      startRefresh();
    },
    invalidate(account: Account, reconcile: boolean) {
      if (active?.scope.account !== account) return;
      if (reconcile) recheckAccess(active);
      // A replacement queue can reconcile while its workspace policy read is pending.
      const installation = active.availability.installation;
      const mode =
        reconcile &&
        (active.refreshNeeded === "workspace" ||
          installation === undefined ||
          installation === false)
          ? "workspace"
          : "signed";
      refreshAgain(active, mode);
    },
    membership(account: Account, channelId: string, joined: boolean) {
      if (observation?.account !== account) {
        if (active) return;
        observation = { account, teams: new Map(), channels: new Map() };
      }
      if (joined && !observation.channels.has(channelId)) return;
      if (!joined) observation.channels.set(channelId, catalogOrder);
      if (active?.scope.account !== account) return;
      if (!joined) {
        if (active.selection?.channelId === channelId)
          active.selection.controller.abort();
        publish(active);
      }
      if (
        joined ||
        active.availability.catalog?.data.channels.some(
          ({ id }) => id === channelId,
        )
      )
        active.scope.recheckCatalog();
    },
    retry(account: Account, teamId: string) {
      const list = selected(account, teamId);
      if (!list || snapshot?.status !== "failed") return;
      // Only a new observation can queue a follow-up behind an active read.
      // Repeated clicks share the existing attempt on each failed source.
      const local = list.readFailed && !list.reading;
      const sync =
        list.syncFailed &&
        !list.applyingSync &&
        list.availability.online &&
        request?.list !== list;
      retryCatalog(list, sync);
      if (local) readAgain(list);
      if (sync) {
        refreshAgain(list, "signed");
        if (!list.availability.catalog) publish(list);
      }
    },
    reopen(account: Account, teamId: string) {
      const list = selected(account, teamId);
      if (!list) return;
      recheckAccess(list);
      readAgain(list);
      refreshAgain(list, "signed");
    },
    async prepareSelection(
      account: Account,
      teamId: string,
      row: WorkingDraftRow,
      signal: AbortSignal,
    ): Promise<WorkingDraftSelection> {
      const list = selected(account, teamId);
      if (!list || signal.aborted) return { kind: "cancelled" };
      list.selection?.controller.abort();
      if (observation?.teams.has(teamId) || channelDenied(list, row.channelId))
        return { kind: "unavailable" };
      const controller = new AbortController();
      list.selection = {
        controller,
        channelId: row.channelId,
        listed: hasChannel(list.availability.catalog, row.channelId),
      };
      return prepareWorkingDraftSelection({
        files: list.scope.files,
        teamId,
        row,
        signal: AbortSignal.any([signal, controller.signal]),
        serverEnabled: () => list.availability.installation !== false,
        failure(error) {
          const issue = workspaceFailure(error, "storage");
          if (issue === "session" || issue === "unauthorized") {
            stop(list);
            sessionIssue(issue);
            return { kind: "cancelled" };
          }
          return { kind: issue === "forbidden" ? "unavailable" : "failed" };
        },
      });
    },
    getSnapshot(account: Account, teamId: string) {
      return selected(account, teamId) ? snapshot : undefined;
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
