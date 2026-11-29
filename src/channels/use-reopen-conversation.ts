import { useLayoutEffect, useMemo, useReducer, useRef } from "react";
import type { TeamWorkspace } from "../entry/AccountTeamWindow.tsx";
import { directoryProblem } from "../mattermost/account-directory-error.ts";
import { mutationFailure } from "../mattermost/mutation-error.ts";
import { ConversationVisibilityError } from "../mattermost/stored-conversation-visibility.ts";

type Step = "writing" | "checking" | "busy" | "unknown" | "refused" | "closed";
type Retry = "write" | "read";
type Operation = {
  step: Step;
  action?: Retry;
};

export function useReopenConversation(
  { connection, team, policy, sessionIssue }: TeamWorkspace,
  settled: (channelId: string) => void,
) {
  const owner = useMemo(
    () => ({
      connection,
      teamId: team.id,
      signal: undefined as AbortSignal | undefined,
      operations: new Map<string, Operation>(),
    }),
    [connection, team.id],
  );
  const [, repaint] = useReducer((count: number) => count + 1, 0);
  const current = useRef({ reload: policy.reloadUser, sessionIssue, settled });
  useLayoutEffect(() => {
    current.current = { reload: policy.reloadUser, sessionIssue, settled };
  });
  useLayoutEffect(() => {
    const controller = new AbortController();
    owner.signal = controller.signal;
    return () => {
      controller.abort();
      owner.operations.clear();
    };
  }, [owner]);

  function publish(id: string, step: Step, action?: Retry) {
    owner.operations.set(id, { step, action });
    repaint();
  }
  function complete(id: string) {
    current.current.settled(id);
    owner.operations.delete(id);
    current.current.reload();
    repaint();
  }
  function handleSession(id: string, error: unknown) {
    const issue = directoryProblem(error);
    if (issue !== "session" && issue !== "unauthorized") return false;
    owner.operations.delete(id);
    repaint();
    current.current.sessionIssue(issue);
    return true;
  }
  async function check(id: string, signal: AbortSignal, manual = false) {
    publish(id, "checking", manual ? "read" : undefined);
    try {
      const result = await owner.connection.readKnownConversationVisibility(
        owner.teamId,
        id,
        signal,
      );
      if (signal.aborted) return;
      if (result === "open") complete(id);
      else {
        current.current.reload();
        publish(id, "closed", "write");
      }
    } catch (error) {
      if (
        !signal.aborted &&
        !handleSession(
          id,
          error instanceof ConversationVisibilityError ? error.cause : error,
        )
      )
        publish(id, "unknown", "read");
    }
  }
  async function open(id: string, signal: AbortSignal, manual = false) {
    publish(id, "writing", manual ? "write" : undefined);
    try {
      await owner.connection.reopenKnownConversation(owner.teamId, id, signal);
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof ConversationVisibilityError) {
        if (error.kind === "busy") {
          publish(id, "busy", "write");
          return;
        }
        if (error.rechecked) {
          if (error.kind === "changed" && error.observed === "closed") {
            current.current.reload();
            publish(id, "closed", "write");
          } else if (!handleSession(id, error.cause))
            publish(id, "unknown", "read");
          return;
        }
      } else {
        let failure: Awaited<ReturnType<typeof mutationFailure>> | undefined;
        try {
          failure = await mutationFailure(error);
        } catch (cause) {
          if (signal.aborted || handleSession(id, cause)) return;
        }
        if (signal.aborted) return;
        if (failure?.kind === "unauthorized") {
          owner.operations.delete(id);
          repaint();
          current.current.sessionIssue("unauthorized");
          return;
        }
        if (failure?.kind === "refused" && failure.refusal.status !== 408) {
          publish(id, "refused", "write");
          return;
        }
      }
      await check(id, signal, manual);
      return;
    }
    if (!signal.aborted) complete(id);
  }

  return {
    status: (id: string) => owner.operations.get(id),
    open(id: string) {
      const { signal } = owner;
      if (
        !navigator.onLine ||
        !signal ||
        signal.aborted ||
        owner.operations.has(id)
      )
        return;
      void open(id, signal);
    },
    retry(id: string) {
      const { signal } = owner;
      const operation = owner.operations.get(id);
      if (
        !navigator.onLine ||
        !signal ||
        signal.aborted ||
        operation?.step === "writing" ||
        operation?.step === "checking"
      )
        return;
      if (operation?.action === "read") void check(id, signal, true);
      else if (operation?.action === "write") void open(id, signal, true);
    },
  };
}
