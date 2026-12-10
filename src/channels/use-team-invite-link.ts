import { useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { observeExpectedInvitation } from "../entry/team-settings-verifications.ts";
import { copyToClipboard } from "./post-action-scope.ts";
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
type CopyFeedback = { kind: "copied" | "copyFailed"; sequence: number };

export function useTeamInviteLink({
  account,
  teamId,
  allowed,
  online,
  accessClosure = false,
  expectedLinks,
  invalidatedUrls,
  unverifiedUrl,
  sessionIssue,
}: {
  account: Pick<WorkspaceConnection, "readTeamInviteLink">;
  teamId: string;
  allowed: boolean;
  online: boolean;
  accessClosure?: boolean;
  expectedLinks?: Map<string, string>;
  invalidatedUrls?: ReadonlySet<string>;
  unverifiedUrl?: string;
  sessionIssue: (issue: "session" | "unauthorized") => void;
}) {
  const read = useRef<AbortController | null>(null);
  const copying = useRef<AbortSignal | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<LinkState>({ kind: "loading" });
  const [feedback, setFeedback] = useState<CopyFeedback | null>(null);
  const onSessionIssue = useEffectEvent(sessionIssue);
  const shown: LinkState = !allowed
    ? { kind: "denied" }
    : !online
      ? { kind: "offline" }
      : accessClosure
        ? { kind: "checkingAccess" }
        : state;
  const url = shown.kind === "ready" ? shown.url : null;

  // biome-ignore lint/correctness/useExhaustiveDependencies: Retry starts a fresh signed read for the same team.
  useLayoutEffect(() => {
    setState({ kind: "loading" });
    setFeedback(null);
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
              : link === unverifiedUrl ||
                  invalidatedUrls?.has(link) ||
                  !observeExpectedInvitation(expectedLinks, teamId, link)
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
    expectedLinks,
    teamId,
    attempt,
    invalidatedUrls,
    unverifiedUrl,
  ]);

  async function copyLink() {
    const signal = read.current?.signal;
    if (!url || !signal || copying.current === signal) return;
    const current = () => !signal.aborted;
    function announce(kind: CopyFeedback["kind"]) {
      if (current())
        setFeedback((previous) => ({
          kind,
          sequence: (previous?.sequence ?? 0) + 1,
        }));
    }
    copying.current = signal;
    try {
      if (await copyToClipboard(url, current)) announce("copied");
    } catch {
      announce("copyFailed");
    } finally {
      if (copying.current === signal) copying.current = null;
    }
  }

  return {
    shown,
    url,
    copyLink,
    feedback: allowed && online && !accessClosure ? feedback : null,
    retry: () => setAttempt((value) => value + 1),
    cancel: () => read.current?.abort(),
  };
}
