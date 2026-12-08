import { useEffect, useRef, useState } from "react";
import type { UpdateUserCustomStatusRequest } from "../../vendor/mattermost/index.js";
import { workspaceFailure } from "../channels/workspace-data.ts";
import { withAbortSignals } from "../device/abort-signal.ts";
import {
  type OwnCustomStatus,
  StatusWriteRefusal,
} from "../mattermost/own-custom-status.ts";
import type { StatusSuggestion } from "../mattermost/recent-custom-statuses.ts";
import type { TeamWorkspace } from "./AccountTeamWindow.tsx";

export type StatusEditorIssue =
  | "load"
  | "refused"
  | "uncertain"
  | "changed"
  | "unchanged"
  | "emoji"
  | "disabled";
type Write = UpdateUserCustomStatusRequest | null;

// A reopened form reads after the preceding mutation so it cannot edit an older snapshot.
// The signed native connection also serializes profile writes across windows.
type Submission = {
  value: Write;
  controller: AbortController;
  active: AbortSignal;
  pending?: Promise<void>;
};
const latestSubmissions = new WeakMap<AbortSignal, Submission>();

function beginSubmission(account: AbortSignal, value: Write): Submission {
  latestSubmissions.get(account)?.controller.abort();
  const controller = new AbortController();
  const submission = {
    value,
    controller,
    active: AbortSignal.any([account, controller.signal]),
  };
  latestSubmissions.set(account, submission);
  return submission;
}

function matches(read: OwnCustomStatus | null, wanted: Write) {
  if (!wanted)
    return (
      !read ||
      (read.status.expiresAt !== null && read.status.expiresAt <= Date.now())
    );
  return (
    read?.status.emoji === wanted.emoji &&
    read.status.text === wanted.text &&
    read.status.expiresAt ===
      (wanted.expiresAt ? Date.parse(wanted.expiresAt) : null)
  );
}

export function useOwnCustomStatusEditor(
  workspace: TeamWorkspace,
  completed: (cleared: boolean, detached: boolean) => void,
  reportDetached: (issue: StatusEditorIssue) => void,
) {
  const { connection, online, sessionIssue } = workspace;
  const [current, setCurrent] = useState<OwnCustomStatus | null | undefined>();
  const [recent, setRecent] = useState<StatusSuggestion[]>([]);
  const [recentFailed, setRecentFailed] = useState(false);
  const [issue, setIssue] = useState<StatusEditorIssue>();
  const [phase, setPhase] = useState<
    "idle" | "saving" | "clearing" | "checking"
  >("idle");
  const busy = phase !== "idle";
  const [attempt, setAttempt] = useState<Submission>();
  const [readCycle, setReadCycle] = useState(() => new AbortController());
  const lifetime = useRef<AbortController | null>(null);
  const working = useRef(false);
  const onDetach = useRef<(() => void) | undefined>(undefined);
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => {
      controller.abort();
      onDetach.current?.();
      onDetach.current = undefined;
    };
  }, []);
  useEffect(() => {
    if (!online || current !== undefined) return;
    const controller = new AbortController();
    void withAbortSignals(
      [controller.signal, readCycle.signal],
      async (signal) => {
        const pending = latestSubmissions.get(connection.lifetime)?.pending;
        if (pending) {
          // The submitting editor reports the outcome. This form needs the current server state.
          await pending.catch(() => {});
          signal.throwIfAborted();
        }
        return connection.readOwnCustomStatus(signal);
      },
    )
      .then((result) => {
        if (controller.signal.aborted || readCycle.signal.aborted) return;
        setIssue(undefined);
        setCurrent(
          result &&
            (result.status.expiresAt === null ||
              result.status.expiresAt > Date.now())
            ? result
            : null,
        );
      })
      .catch((error) => {
        if (controller.signal.aborted || readCycle.signal.aborted) return;
        const failure = workspaceFailure(error, "network");
        if (failure === "unauthorized" || failure === "session")
          sessionIssue(failure);
        else setIssue("load");
      });
    return () => controller.abort();
  }, [connection, current, online, readCycle, sessionIssue]);
  useEffect(() => {
    if (!online) return;
    const controller = new AbortController();
    void withAbortSignals([controller.signal, readCycle.signal], (signal) =>
      connection.readRecentCustomStatuses(signal),
    )
      .then((rows) => {
        if (!controller.signal.aborted && !readCycle.signal.aborted) {
          setRecent(rows);
          setRecentFailed(false);
        }
      })
      .catch((error) => {
        if (controller.signal.aborted || readCycle.signal.aborted) return;
        const failure = workspaceFailure(error, "network");
        if (failure === "unauthorized" || failure === "session")
          sessionIssue(failure);
        else setRecentFailed(true);
      });
    return () => controller.abort();
  }, [connection, online, readCycle, sessionIssue]);

  async function submit(value: Write, verify = false) {
    const signal = lifetime.current?.signal;
    if (
      !signal ||
      signal.aborted ||
      working.current ||
      !online ||
      (!verify &&
        workspace.policy.server.value?.customUserStatusesEnabled !== true) ||
      current === undefined
    )
      return;
    const submission = verify
      ? attempt
      : beginSubmission(connection.lifetime, value);
    if (!submission || submission.active.aborted) {
      setAttempt(undefined);
      setCurrent(undefined);
      return;
    }
    const active = submission.active;
    working.current = true;
    setPhase(verify ? "checking" : value === null ? "clearing" : "saving");
    setIssue(undefined);
    const report = (issue: StatusEditorIssue) => {
      if (signal.aborted) reportDetached(issue);
      else setIssue(issue);
    };
    function difference(result: OwnCustomStatus | null) {
      const before = current?.status;
      const after = result?.status;
      return before?.emoji === after?.emoji &&
        before?.text === after?.text &&
        before?.expiresAt === after?.expiresAt
        ? "unchanged"
        : "changed";
    }
    onDetach.current = undefined;
    function observeAfterClose() {
      if (active.aborted) return;
      let reading = false;
      let reconnected = false;
      const observe = async () => {
        if (active.aborted || !navigator.onLine) return;
        if (reading) {
          reconnected = true;
          return;
        }
        reading = true;
        try {
          do {
            reconnected = false;
            try {
              const result = await connection.readOwnCustomStatus(active);
              if (active.aborted) return;
              window.removeEventListener("online", observe);
              if (matches(result, value)) completed(value === null, true);
              else reportDetached(difference(result));
              return;
            } catch (error) {
              if (active.aborted) return;
              const failure = workspaceFailure(error, "network");
              if (failure === "unauthorized" || failure === "session") {
                window.removeEventListener("online", observe);
                sessionIssue(failure);
                return;
              }
            }
          } while (reconnected && navigator.onLine);
          reportDetached("uncertain");
        } finally {
          reading = false;
        }
      };
      window.addEventListener("online", observe, { signal: active });
      void observe();
    }
    const uncertain = () => {
      if (signal.aborted) observeAfterClose();
      else {
        onDetach.current = observeAfterClose;
        setIssue("uncertain");
      }
    };
    try {
      if (!verify) {
        setAttempt(submission);
        try {
          const write = connection.writeOwnCustomStatus(value);
          submission.pending = write;
          try {
            await write;
          } finally {
            submission.pending = undefined;
          }
        } catch (error) {
          if (
            active.aborted ||
            (error instanceof DOMException && error.name === "AbortError")
          )
            return;
          if (error instanceof StatusWriteRefusal) {
            setAttempt(undefined);
            if (error.reason === "disabled")
              workspace.policy.disableCustomStatuses();
            report(error.reason);
            return;
          }
          const failure = workspaceFailure(error, "network");
          if (failure === "session" || failure === "unauthorized") {
            sessionIssue(failure);
            return;
          }
          uncertain();
          return;
        }
      }
      active.throwIfAborted();
      const result = await connection.readOwnCustomStatus(active);
      if (active.aborted) return;
      if (matches(result, value)) {
        completed(value === null, signal.aborted);
        return;
      }
      setCurrent(result);
      setAttempt(undefined);
      report(difference(result));
    } catch (error) {
      if (
        active.aborted ||
        (error instanceof DOMException && error.name === "AbortError")
      )
        return;
      const failure = workspaceFailure(error, "network");
      if (failure === "unauthorized" || failure === "session")
        sessionIssue(failure);
      else uncertain();
    } finally {
      working.current = false;
      if (!signal.aborted) setPhase("idle");
    }
  }
  return {
    current,
    recent,
    recentFailed,
    issue:
      workspace.policy.server.value?.customUserStatusesEnabled !== true
        ? ("disabled" as const)
        : issue,
    busy,
    phase,
    attempt,
    submit,
    retry: () => {
      readCycle.abort();
      setReadCycle(new AbortController());
    },
    edit: () => setIssue(undefined),
  };
}
