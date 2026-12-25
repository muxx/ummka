import { useEffect, useLayoutEffect, useRef, useState } from "react";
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

async function afterSubmission<T>(
  account: AbortSignal,
  signal: AbortSignal,
  read: (signal: AbortSignal) => Promise<T>,
) {
  // Both snapshots must include the preceding write, even on a quick reopen.
  const pending = latestSubmissions.get(account)?.pending;
  if (pending) {
    await pending.catch(() => {});
    signal.throwIfAborted();
  }
  return read(signal);
}

export function useOwnCustomStatusEditor(
  workspace: TeamWorkspace,
  completed: (cleared: boolean, detached: boolean) => void,
  reportDetached: (issue: StatusEditorIssue) => void,
) {
  const { connection, online, sessionIssue } = workspace;
  const [current, setCurrent] = useState<OwnCustomStatus | null | undefined>();
  const [recent, setRecent] = useState<StatusSuggestion[] | null | "retry">();
  const [issue, setIssue] = useState<StatusEditorIssue>();
  const [phase, setPhase] = useState<
    "idle" | "saving" | "clearing" | "checking"
  >("idle");
  const busy = phase !== "idle";
  const [attempt, setAttempt] = useState<Submission>();
  const [profilePending, setProfilePending] = useState(false);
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
  useLayoutEffect(() => {
    if (!online || current !== undefined) return;
    setProfilePending(true);
    const controller = new AbortController();
    void withAbortSignals([controller.signal, readCycle.signal], (signal) =>
      afterSubmission(connection.lifetime, signal, (active) =>
        connection.readOwnCustomStatus(active),
      ),
    )
      .then((result) => {
        if (controller.signal.aborted || readCycle.signal.aborted) return;
        setProfilePending(false);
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
        setProfilePending(false);
        const failure = workspaceFailure(error, "network");
        if (failure === "unauthorized" || failure === "session")
          sessionIssue(failure);
        else setIssue("load");
      });
    return () => controller.abort();
  }, [connection, current, online, readCycle, sessionIssue]);
  useEffect(() => {
    if (!online || (recent !== undefined && recent !== "retry")) return;
    const controller = new AbortController();
    void afterSubmission(connection.lifetime, controller.signal, (active) =>
      connection.readRecentCustomStatuses(active),
    )
      .then((rows) => {
        if (!controller.signal.aborted) {
          setRecent(rows);
        }
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        const failure = workspaceFailure(error, "network");
        if (failure === "unauthorized" || failure === "session")
          sessionIssue(failure);
        else setRecent(null);
      });
    return () => controller.abort();
  }, [connection, online, recent, sessionIssue]);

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
    // Keep the last server response visible until this attempt has a result.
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
  const choicesPending =
    online &&
    ((current === undefined && issue !== "load") || recent === undefined);
  const reading =
    choicesPending || (online && (profilePending || recent === "retry"));
  // A retry can outlive the other initial read. Keep the opening layout
  // until both settle, without expanding it again on a later retry.
  const [opened, setOpened] = useState(false);
  useLayoutEffect(() => {
    if (online && !reading) setOpened(true);
  }, [online, reading]);
  return {
    current,
    recent: Array.isArray(recent) ? recent : [],
    recentFailed: recent === null,
    choicesPending: choicesPending || (!opened && reading),
    waiting: !opened,
    reading,
    issue:
      workspace.policy.server.value?.customUserStatusesEnabled !== true
        ? ("disabled" as const)
        : issue,
    busy,
    phase,
    attempt,
    submit,
    retryRecent: () => setRecent("retry"),
    retryingProfile: profilePending && issue === "load",
    retryProfile: () => {
      if (!online || profilePending) return;
      readCycle.abort();
      setReadCycle(new AbortController());
    },
    edit: () => setIssue(undefined),
  };
}
