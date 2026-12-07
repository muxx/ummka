import { useEffect, useRef, useState } from "react";
import {
  ResponseError,
  type UpdateUserCustomStatusRequest,
} from "../../vendor/mattermost/index.js";
import { workspaceFailure } from "../channels/workspace-data.ts";
import { withAbortSignals } from "../device/abort-signal.ts";
import {
  type OwnCustomStatus,
  StatusEmojiNotFound,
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
  const [attempt, setAttempt] = useState<{ value: Write }>();
  const [readCycle, setReadCycle] = useState(() => new AbortController());
  const lifetime = useRef<AbortController | null>(null);
  const working = useRef(false);
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => {
      controller.abort();
    };
  }, []);
  useEffect(() => {
    if (!online || current !== undefined) return;
    const controller = new AbortController();
    void withAbortSignals([controller.signal, readCycle.signal], (signal) =>
      connection.readOwnCustomStatus(signal),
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
      current === undefined
    )
      return;
    working.current = true;
    setPhase(verify ? "checking" : value === null ? "clearing" : "saving");
    setIssue(undefined);
    const report = (issue: StatusEditorIssue) => {
      if (signal.aborted) reportDetached(issue);
      else setIssue(issue);
    };
    try {
      if (!verify) {
        setAttempt({ value });
        try {
          await connection.writeOwnCustomStatus(value);
        } catch (error) {
          if (
            connection.lifetime.aborted ||
            (error instanceof DOMException && error.name === "AbortError")
          )
            return;
          if (error instanceof StatusEmojiNotFound) {
            setAttempt(undefined);
            report("emoji");
            return;
          }
          if (error instanceof ResponseError) {
            const status = error.response.status;
            if (status === 401) {
              sessionIssue("unauthorized");
              return;
            }
            if (status === 501 || (status >= 400 && status < 500)) {
              setAttempt(undefined);
              report(status === 501 ? "disabled" : "refused");
              return;
            }
          } else {
            const failure = workspaceFailure(error, "network");
            if (failure === "session" || failure === "unauthorized") {
              sessionIssue(failure);
              return;
            }
          }
          report("uncertain");
          return;
        }
      }
      const result = await connection.readOwnCustomStatus();
      if (matches(result, value)) {
        completed(value === null, signal.aborted);
        return;
      }
      const before = current?.status;
      const after = result?.status;
      const unchanged =
        before?.emoji === after?.emoji &&
        before?.text === after?.text &&
        before?.expiresAt === after?.expiresAt;
      setCurrent(result);
      setAttempt(undefined);
      report(unchanged ? "unchanged" : "changed");
    } catch (error) {
      if (
        connection.lifetime.aborted ||
        (error instanceof DOMException && error.name === "AbortError")
      )
        return;
      const failure = workspaceFailure(error, "network");
      if (failure === "unauthorized" || failure === "session")
        sessionIssue(failure);
      else report("uncertain");
    } finally {
      working.current = false;
      if (!signal.aborted) setPhase("idle");
    }
  }
  return {
    current,
    recent,
    recentFailed,
    issue,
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
