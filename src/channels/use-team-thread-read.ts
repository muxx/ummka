import { useLayoutEffect, useMemo, useReducer } from "react";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { workspaceFailure } from "./workspace-data.ts";

type Phase = "writing" | "checking" | "unknown" | "forbidden" | "complete";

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
      phase: undefined as Phase | undefined,
    }),
    [connection, teamId],
  );
  const [, changed] = useReducer((n: number) => n + 1, 0);
  useLayoutEffect(() => {
    const owner = new AbortController();
    scope.signal = AbortSignal.any([owner.signal, scope.connection.lifetime]);
    return () => {
      owner.abort();
      scope.signal = null;
      scope.phase = undefined;
    };
  }, [scope]);
  async function run(
    write: (signal: AbortSignal) => Promise<void>,
    check: (signal: AbortSignal) => Promise<boolean>,
  ) {
    const signal = scope.signal;
    const prior = scope.phase;
    if (
      !signal ||
      signal.aborted ||
      prior === "writing" ||
      prior === "checking"
    )
      return;
    function set(phase: Phase) {
      if (signal?.aborted) return;
      scope.phase = phase;
      changed();
    }
    try {
      if (prior !== "unknown") {
        set("writing");
        // The confirmed write also covers personal threads in other teams.
        await write(scope.connection.lifetime);
        signal.throwIfAborted();
      }
      set("checking");
      const confirmed = await check(signal);
      set(confirmed ? "complete" : "unknown");
    } catch (error) {
      if (signal.aborted) return;
      const issue = workspaceFailure(error, "network");
      if (issue === "session" || issue === "unauthorized") sessionIssue(issue);
      else set(issue === "forbidden" ? "forbidden" : "unknown");
    }
  }
  return { scope, phase: scope.phase, run };
}
