import type { ScheduledPost } from "../../vendor/mattermost/index.js";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { workspaceFailure } from "./workspace-data.ts";

type Scope = {
  account: Pick<
    WorkspaceConnection,
    "readStoredScheduledPosts" | "refreshStoredScheduledPosts"
  >;
  teamId: string;
};

type Schedule = {
  team: readonly ScheduledPost[] | null;
  directChannels: readonly ScheduledPost[] | null;
  rows: readonly ScheduledPost[];
};

type Status = "loading" | "refreshing" | "ready" | "offline" | "failed";
type Snapshot = Schedule & { status: Status | "closed" };

const unknown: Schedule = { team: null, directChannels: null, rows: [] };
export const closedSchedule: Snapshot = { ...unknown, status: "closed" };
export const loadingSchedule: Snapshot = { ...unknown, status: "loading" };

function orderSchedule({ team, directChannels }: Omit<Schedule, "rows">) {
  const rows = [...(team ?? []), ...(directChannels ?? [])];
  rows.sort(
    (a, b) =>
      a.scheduledAt - b.scheduledAt ||
      a.createAt - b.createAt ||
      (a.id < b.id ? -1 : Number(a.id > b.id)),
  );
  return { team, directChannels, rows };
}

type OpenList = {
  scope: Scope;
  cache: Schedule;
  initialRead: boolean;
  online: boolean;
  refreshNeeded: boolean;
};

function sameSelection(a: Scope, b: Scope | null) {
  return a.account === b?.account && a.teamId === b.teamId;
}

export function createScheduledPostList(
  sessionIssue: (issue: "session" | "unauthorized") => void,
) {
  let active: OpenList | undefined;
  let request: AbortController | undefined;
  let snapshot: { scope: Scope; state: Snapshot } | undefined;
  let retained: { scope: Scope; cache: Schedule } | undefined;
  const listeners = new Set<() => void>();

  function retainedFor(scope: Scope) {
    return retained && sameSelection(retained.scope, scope)
      ? retained.cache
      : undefined;
  }

  function save(list: OpenList, cache: Schedule) {
    list.cache = cache;
    retained =
      cache.team !== null || cache.directChannels !== null
        ? { scope: list.scope, cache }
        : undefined;
  }

  function publish(list: OpenList, status: Status) {
    if (active !== list) return;
    snapshot = { scope: list.scope, state: { ...list.cache, status } };
    for (const listener of listeners) listener();
  }

  function fail(list: OpenList, status: "storage" | "network", error: unknown) {
    const issue = workspaceFailure(error, status);
    if (active !== list) return;
    if (issue === "session" || issue === "unauthorized") {
      save(list, unknown);
      list.refreshNeeded = false;
      sessionIssue(issue);
    }
    publish(list, "failed");
  }

  async function read(list: OpenList) {
    const { account, teamId } = list.scope;
    return orderSchedule(await account.readStoredScheduledPosts(teamId));
  }

  async function refresh(list: OpenList, abort: AbortController) {
    const { account, teamId } = list.scope;
    const { signal } = abort;
    let source: "storage" | "network" = "network";
    try {
      publish(list, "refreshing");
      await account.refreshStoredScheduledPosts(teamId, true, signal);
      signal.throwIfAborted();
      source = "storage";
      // A newer commit in a second signed window can supersede this response.
      const cache = await read(list);
      if (signal.aborted) return;
      save(list, cache);
      publish(list, list.refreshNeeded ? "refreshing" : "ready");
    } catch (error) {
      if (!signal.aborted) fail(list, source, error);
    } finally {
      request = undefined;
      startRefresh();
    }
  }

  function startRefresh() {
    const list = active;
    if (
      !list ||
      list.initialRead ||
      !list.online ||
      !list.refreshNeeded ||
      request
    )
      return;
    list.refreshNeeded = false;
    request = new AbortController();
    // Keep the slot until cancellation has released the previous signed load.
    void refresh(list, request);
  }

  function stop() {
    active = undefined;
    request?.abort();
    snapshot = undefined;
    for (const listener of listeners) listener();
  }

  return {
    open(scope: Scope, online = false) {
      if (active) stop();
      const list: OpenList = {
        scope,
        cache: retainedFor(scope) ?? unknown,
        initialRead: true,
        online,
        refreshNeeded: online,
      };
      active = list;
      publish(
        list,
        list.cache === unknown ? "loading" : online ? "refreshing" : "offline",
      );
      void read(list)
        .then((cache) => {
          if (active !== list) return;
          save(list, cache);
          publish(list, list.online ? "refreshing" : "offline");
        })
        .catch((error: unknown) => fail(list, "storage", error))
        .finally(() => {
          list.initialRead = false;
          if (active === list) startRefresh();
        });
      return () => {
        if (active === list) stop();
      };
    },

    // The account window applies this even while the section is unmounted.
    retainForSelection(scope: Scope | null) {
      if (retained && !sameSelection(retained.scope, scope))
        retained = undefined;
      if (active && !sameSelection(active.scope, scope)) stop();
    },

    retainedFor,

    setOnline(scope: Scope, online: boolean) {
      const list = active;
      if (!list || list.scope !== scope || list.online === online) return;
      list.online = online;
      if (online) {
        list.refreshNeeded = true;
        startRefresh();
      } else {
        request?.abort();
        publish(list, "offline");
      }
    },

    invalidate(account: Scope["account"]) {
      if (!active || active.scope.account !== account) return;
      active.refreshNeeded = true;
      startRefresh();
    },

    retry(scope: Scope) {
      if (active?.scope !== scope || request) return;
      active.refreshNeeded = true;
      startRefresh();
    },

    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
