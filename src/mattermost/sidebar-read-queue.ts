import { ResponseError } from "../../vendor/mattermost/index.js";
import { releaseErrorBody } from "./account-directory-error.ts";
import { waitForActiveRead } from "./read-reconciliation.ts";

// A signed action owns its readback through publication. A passive check waits
// for existing actions and yields its SQLite reservation when a new one starts.
export function createDirectoryReadQueue(foreground: "ordered" | "concurrent") {
  let actions = Promise.resolve();
  let reservations = Promise.resolve();
  let checks = Promise.resolve();
  let idle = new AbortController();
  function release<T>(result: Promise<T>) {
    return result.then(
      () => {},
      () => {},
    );
  }
  function action<T>(
    signal: AbortSignal,
    read: (active: AbortSignal) => Promise<T>,
  ) {
    const previous = actions;
    const start = foreground === "ordered" ? previous : Promise.resolve();
    const result = start.then(() => {
      signal.throwIfAborted();
      return read(signal);
    });
    // Independent roster reads keep their original completion order. Passive
    // work waits until all foreground readers have finished or left.
    actions =
      foreground === "ordered"
        ? release(result)
        : Promise.all([
            previous,
            release(waitForActiveRead(signal, result)),
          ]).then(() => {});
    idle.abort();
    idle = new AbortController();
    return result;
  }
  function passive<T>(
    signal: AbortSignal,
    read: (active: AbortSignal) => Promise<T>,
  ) {
    const result = checks.then(async () => {
      for (;;) {
        signal.throwIfAborted();
        const turn = idle.signal;
        await actions;
        if (turn.aborted) continue;
        const active = AbortSignal.any([signal, turn]);
        try {
          active.throwIfAborted();
          const value = await read(active);
          if (!turn.aborted) return value;
        } catch (error) {
          if (!turn.aborted) throw error;
          if (error instanceof ResponseError) releaseErrorBody(error);
        }
      }
    });
    const current = waitForActiveRead(signal, result);
    checks = release(current);
    return current;
  }
  function reserve<T>(signal: AbortSignal, begin: () => Promise<T>) {
    // IPC dispatch order does not determine SQLite lock order. Wait only for
    // the preceding reservation, never for the signed HTTP read it started.
    const result = reservations.then(() => {
      signal.throwIfAborted();
      return begin();
    });
    reservations = release(result);
    return result;
  }
  return { action, passive, reserve };
}

// Both foreground actions and directory reconciliation can interrupt history.
// Within that group, actions still interrupt a refocus or event-driven read.
function accountDirectoryQueue(foreground: "ordered" | "concurrent") {
  const directory = createDirectoryReadQueue(foreground);
  const history = createDirectoryReadQueue("concurrent");
  function directoryTurn(method: "action" | "passive") {
    return <T>(
      signal: AbortSignal,
      read: (active: AbortSignal) => Promise<T>,
    ) => history.action(signal, (active) => directory[method](active, read));
  }
  return {
    action: directoryTurn("action"),
    passive: directoryTurn("passive"),
    background: history.passive,
    reserve: directory.reserve,
  };
}

type DirectoryQueue = ReturnType<typeof accountDirectoryQueue>;
type TeamQueues = Map<string, DirectoryQueue>;
const accounts = new WeakMap<AbortSignal, TeamQueues>();
const connections = new Map<
  string,
  {
    teams: TeamQueues;
    roster: DirectoryQueue;
    count: number;
  }
>();

// The history observer and the workspace can use separate native handles for
// the same SQLite account. They must order their signed directory reads together.
export function bindAccountDirectoryReads(
  server: string,
  user: string,
  lifetime: AbortSignal,
) {
  lifetime.throwIfAborted();
  const key = JSON.stringify([server, user]);
  let scope = connections.get(key);
  if (!scope) {
    scope = {
      teams: new Map(),
      roster: accountDirectoryQueue("concurrent"),
      count: 0,
    };
    connections.set(key, scope);
  }
  scope.count++;
  accounts.set(lifetime, scope.teams);
  const bound = scope;
  lifetime.addEventListener(
    "abort",
    () => {
      accounts.delete(lifetime);
      if (--bound.count === 0) connections.delete(key);
    },
    { once: true },
  );
  return scope.roster;
}

export function sidebarReadsFor(lifetime: AbortSignal, team: string) {
  let teams = accounts.get(lifetime);
  if (!teams) {
    teams = new Map();
    accounts.set(lifetime, teams);
  }
  let reads = teams.get(team);
  if (!reads) {
    reads = accountDirectoryQueue("ordered");
    teams.set(team, reads);
  }
  return reads;
}

export function refreshNavigationSidebar<T>(
  account: {
    lifetime: AbortSignal;
    refreshTeamSidebar(team: string, signal: AbortSignal): Promise<T>;
  },
  team: string,
  signal: AbortSignal,
) {
  return sidebarReadsFor(account.lifetime, team).action(signal, (active) =>
    account.refreshTeamSidebar(team, active),
  );
}
