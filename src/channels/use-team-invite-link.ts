import { useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { workspaceFailure } from "./workspace-data.ts";

type LinkState =
  | {
      kind:
        | "loading"
        | "unavailable"
        | "denied"
        | "failed"
        | "offline"
        | "checkingAccess";
    }
  | { kind: "ready"; url: string };

export function useTeamInviteLink({
  account,
  teamId,
  allowed,
  online,
  accessClosure = false,
  invalidatedUrls,
  unverifiedUrl,
  sessionIssue,
}: {
  account: Pick<WorkspaceConnection, "readTeamInviteLink">;
  teamId: string;
  allowed: boolean;
  online: boolean;
  accessClosure?: boolean;
  invalidatedUrls?: ReadonlySet<string>;
  unverifiedUrl?: string;
  sessionIssue: (issue: "session" | "unauthorized") => void;
}) {
  const read = useRef<AbortController | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<LinkState>({ kind: "loading" });
  const onSessionIssue = useEffectEvent(sessionIssue);
  const shown: LinkState = !allowed
    ? { kind: "denied" }
    : !online
      ? { kind: "offline" }
      : accessClosure
        ? { kind: "checkingAccess" }
        : state;

  // biome-ignore lint/correctness/useExhaustiveDependencies: Retry starts a fresh signed read for the same team.
  useLayoutEffect(() => {
    setState({ kind: "loading" });
    if (!allowed || !online || accessClosure) return;
    const controller = new AbortController();
    read.current = controller;
    const { signal } = controller;
    void account.readTeamInviteLink(teamId, signal).then(
      (link) => {
        if (!signal.aborted)
          setState(
            !link
              ? { kind: "unavailable" }
              : link === unverifiedUrl || invalidatedUrls?.has(link)
                ? { kind: "failed" }
                : { kind: "ready", url: link },
          );
      },
      (error: unknown) => {
        if (signal.aborted) return;
        const issue = workspaceFailure(error, "network");
        if (issue === "session" || issue === "unauthorized")
          onSessionIssue(issue);
        setState({
          kind:
            issue === "network" || issue === "storage" ? "failed" : "denied",
        });
      },
    );
    return () => {
      controller.abort();
      read.current = null;
    };
  }, [
    account,
    allowed,
    online,
    accessClosure,
    teamId,
    attempt,
    invalidatedUrls,
    unverifiedUrl,
  ]);

  return {
    shown,
    retry: () => setAttempt((value) => value + 1),
    cancel: () => read.current?.abort(),
  };
}
