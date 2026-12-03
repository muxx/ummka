import { useLayoutEffect, useMemo, useReducer } from "react";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { workspaceFailure } from "./workspace-data.ts";

type Receipt = { confirmed: number; requested: number };
type Phase = "writing" | "checking" | "unknown" | "forbidden" | "complete";
type Attempt = { phase: Phase; receipt?: Receipt };

export function useBulkRead(
  connection: WorkspaceConnection,
  teamId: string,
  sessionIssue: (issue: "session" | "unauthorized") => void,
) {
  const scope = useMemo(
    () => ({
      connection,
      teamId,
      signal: null as AbortSignal | null,
      attempts: new Map<string, Attempt>(),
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
      scope.attempts.clear();
    };
  }, [scope]);
  async function run(
    key: string,
    write: (signal: AbortSignal) => Promise<Receipt | undefined>,
    check: (signal: AbortSignal) => Promise<boolean>,
  ) {
    const signal = scope.signal;
    const prior = scope.attempts.get(key);
    if (
      !signal ||
      signal.aborted ||
      prior?.phase === "writing" ||
      prior?.phase === "checking"
    )
      return;
    let receipt = prior?.phase === "unknown" ? prior.receipt : undefined;
    function set(phase: Phase) {
      if (signal?.aborted) return;
      scope.attempts.set(key, { phase, receipt });
      changed();
    }
    try {
      if (prior?.phase !== "unknown") {
        set("writing");
        receipt = await write(signal);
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
  return { attempts: scope.attempts, run };
}
