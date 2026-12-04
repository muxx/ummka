import { useLayoutEffect, useMemo, useSyncExternalStore } from "react";
import { withAbortSignals } from "../device/abort-signal.ts";
import { threadBulkWaitMs } from "../mattermost/account-followed-threads.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { workspaceFailure } from "./workspace-data.ts";

type Phase = "writing" | "checking" | "unknown" | "forbidden" | "complete";

function createAttempt() {
  let phase: Phase | undefined;
  const listeners = new Set<() => void>();
  return {
    snapshot: () => phase,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    set(next: Phase) {
      phase = next;
      for (const listener of listeners) listener();
    },
  };
}
const accounts = new WeakMap<
  AbortSignal,
  Map<string, ReturnType<typeof createAttempt>>
>();
function attemptFor(lifetime: AbortSignal, team: string) {
  let teams = accounts.get(lifetime);
  if (!teams) {
    teams = new Map();
    accounts.set(lifetime, teams);
  }
  let attempt = teams.get(team);
  if (!attempt) {
    attempt = createAttempt();
    teams.set(team, attempt);
  }
  return attempt;
}

export function useTeamThreadRead(
  connection: WorkspaceConnection,
  teamId: string,
  sessionIssue: (issue: "session" | "unauthorized") => void,
) {
  const scope = useMemo(
    () => ({
      connection,
      teamId,
      signal: null as AbortSignal | null,
      attempt: attemptFor(connection.lifetime, teamId),
    }),
    [connection, teamId],
  );
  const phase = useSyncExternalStore(
    scope.attempt.subscribe,
    scope.attempt.snapshot,
  );
  useLayoutEffect(() => {
    const owner = new AbortController();
    scope.signal = AbortSignal.any([owner.signal, scope.connection.lifetime]);
    return () => {
      owner.abort();
      scope.signal = null;
    };
  }, [scope]);
  async function run(
    write: (signal: AbortSignal) => Promise<void>,
    check: (signal: AbortSignal) => Promise<boolean>,
  ) {
    const signal = scope.signal;
    const prior = scope.attempt.snapshot();
    if (
      !signal ||
      signal.aborted ||
      prior === "writing" ||
      prior === "checking"
    )
      return;
    const { set } = scope.attempt;
    try {
      if (prior !== "unknown") {
        set("writing");
        // The confirmed write also covers personal threads in other teams.
        await write(scope.connection.lifetime);
        if (signal.aborted) {
          set("unknown");
          return;
        }
      }
      set("checking");
      const deadline = new AbortController();
      const timer = setTimeout(() => deadline.abort(), threadBulkWaitMs);
      try {
        const confirmed = await withAbortSignals(
          [signal, deadline.signal],
          check,
        );
        set(confirmed && !signal.aborted ? "complete" : "unknown");
      } finally {
        clearTimeout(timer);
      }
    } catch (error) {
      if (signal.aborted) {
        set("unknown");
        return;
      }
      const issue = workspaceFailure(error, "network");
      if (issue === "session" || issue === "unauthorized") {
        set("unknown");
        sessionIssue(issue);
      } else set(issue === "forbidden" ? "forbidden" : "unknown");
    }
  }
  return { scope, phase, run };
}
