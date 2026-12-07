import { useLayoutEffect, useMemo, useReducer, useRef } from "react";
import { ResponseError } from "../../vendor/mattermost/index.js";
import type { TeamWorkspace } from "../entry/AccountTeamWindow.tsx";
import type { EntryLanguage } from "../entry/language.ts";
import { directoryProblem } from "../mattermost/account-directory-error.ts";
import {
  mutationFailure,
  WriteSuperseded,
} from "../mattermost/mutation-error.ts";
import { ConversationVisibilityError } from "../mattermost/stored-conversation-visibility.ts";
import { closeConversationCopy } from "./close-conversation-copy.ts";
import type { ReportWorkspaceFeedback } from "./WorkspaceFeedback.tsx";
import { workspaceCopy } from "./workspace-copy.ts";

type Commit = () => Promise<boolean>;
type CloseCommand = {
  catalogTeamId: string;
  current: () => boolean;
  beforeWrite: () => Promise<void>;
  settled: (closed: boolean) => void;
};
type Operation = {
  step: "writing" | "checking" | "unknown" | "busy";
  commit?: Commit;
  command?: CloseCommand;
};
type Connection = Pick<
  TeamWorkspace["connection"],
  "closeKnownConversation" | "readKnownConversationVisibility"
>;
type Owner = {
  connection: Connection;
  teamId: string;
  signal?: AbortSignal;
  work: Map<string, Operation>;
};
export type CloseConversationControl = {
  label: string;
  pending: boolean;
  confirm: boolean;
  activate: (command?: CloseCommand) => void;
};

export function useCloseConversations({
  connection,
  teamId,
  online,
  language,
  reportFeedback,
  sessionIssue,
  reloadVisibility,
  prepare,
}: {
  connection: Connection;
  teamId: string;
  online: boolean;
  language: EntryLanguage;
  reportFeedback: ReportWorkspaceFeedback;
  sessionIssue: TeamWorkspace["sessionIssue"];
  reloadVisibility: () => void;
  prepare: (id: string) => Promise<Commit | null>;
}) {
  const text = closeConversationCopy[language];
  const selectionError = workspaceCopy[language].selected;
  const owner = useMemo<Owner>(
    () => ({ connection, teamId, work: new Map() }),
    [connection, teamId],
  );
  const [, repaint] = useReducer((count: number) => count + 1, 0);
  const latest = useRef({
    online,
    text,
    selectionError,
    sessionIssue,
    reloadVisibility,
  });
  useLayoutEffect(() => {
    latest.current = {
      online,
      text,
      selectionError,
      sessionIssue,
      reloadVisibility,
    };
  });
  useLayoutEffect(() => {
    const controller = new AbortController();
    owner.signal = controller.signal;
    return () => {
      controller.abort();
      owner.signal = undefined;
    };
  }, [owner]);

  function notify(
    message: string,
    tone: "success" | "error" | "info" = "error",
  ) {
    reportFeedback(message, { check: tone === "success", tone });
  }
  async function confirmed(
    id: string,
    operation: Operation,
    signal: AbortSignal,
  ) {
    const kept = await operation.commit?.();
    if (signal.aborted) return;
    const { reloadVisibility, text, selectionError } = latest.current;
    reloadVisibility();
    operation.command?.settled(true);
    owner.work.delete(id);
    repaint();
    if (kept === false) notify(`${text.closed}. ${selectionError}`);
    else notify(text.closed, "success");
  }
  function reportOpen(id: string) {
    owner.work.get(id)?.command?.settled(false);
    latest.current.reloadVisibility();
    owner.work.delete(id);
    repaint();
    notify(latest.current.text.open);
  }
  function reportUnknown(op: Operation, error: unknown) {
    const issue = directoryProblem(
      error instanceof ConversationVisibilityError ? error.cause : error,
    );
    if (issue === "session" || issue === "unauthorized")
      latest.current.sessionIssue(issue);
    op.step = "unknown";
    repaint();
    notify(latest.current.text.unknown);
  }
  async function verify(id: string, op: Operation, signal: AbortSignal) {
    let value: "open" | "closed";
    try {
      value = await owner.connection.readKnownConversationVisibility(
        op.command?.catalogTeamId ?? owner.teamId,
        id,
        signal,
      );
      signal.throwIfAborted();
    } catch (error) {
      if (!signal.aborted) reportUnknown(op, error);
      return;
    }
    if (value === "closed") await confirmed(id, op, signal);
    else reportOpen(id);
  }
  async function write(id: string, op: Operation, signal: AbortSignal) {
    const prepared = await prepare(id);
    if (signal.aborted) return;
    if (op.command && !op.command.current()) {
      owner.work.delete(id);
      repaint();
      return;
    }
    if (!prepared) {
      owner.work.delete(id);
      repaint();
      notify(latest.current.selectionError);
      return;
    }
    op.commit = prepared;
    notify(latest.current.text.writing, "info");
    try {
      if (op.command) {
        await owner.connection.closeKnownConversation(
          op.command.catalogTeamId,
          id,
          signal,
          op.command.beforeWrite,
        );
      } else {
        await owner.connection.closeKnownConversation(owner.teamId, id, signal);
      }
      signal.throwIfAborted();
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof WriteSuperseded) {
        owner.work.delete(id);
        repaint();
        return;
      }
      const visibility =
        error instanceof ConversationVisibilityError ? error : null;
      if (visibility?.kind === "busy") {
        op.step = "busy";
        op.commit = undefined;
        repaint();
        notify(latest.current.text.busy);
        return;
      }
      if (visibility?.rechecked) {
        if (visibility.kind === "changed" && visibility.observed === "open")
          reportOpen(id);
        else reportUnknown(op, visibility);
        return;
      }
      const failure = await mutationFailure(error).catch(() => null);
      if (signal.aborted) return;
      if (failure?.kind === "unauthorized") {
        owner.work.delete(id);
        repaint();
        latest.current.sessionIssue("unauthorized");
        return;
      }
      if (
        failure?.kind === "refused" &&
        (!(error instanceof ResponseError) || error.response.status !== 408)
      ) {
        owner.work.delete(id);
        repaint();
        op.command?.settled(false);
        notify(latest.current.text.refused);
        return;
      }
      op.step = "checking";
      repaint();
      notify(
        visibility ? latest.current.text.checking : latest.current.text.lost,
        "info",
      );
      await verify(id, op, signal);
      return;
    }
    await confirmed(id, op, signal);
  }

  function action(
    id: string,
    kind: string,
    archived: boolean,
    phone = false,
  ): CloseConversationControl | undefined {
    if (archived || (kind !== "D" && kind !== "G")) return;
    const step = owner.work.get(id)?.step;
    const pending = step === "writing" || step === "checking";
    const label =
      step === "busy"
        ? text.repeat
        : step === "unknown"
          ? text.check
          : step === "checking"
            ? text.checking
            : step === "writing"
              ? text.writing
              : phone && kind === "G"
                ? text.group
                : text.action;
    return {
      label,
      pending,
      confirm: phone && (!step || step === "busy") && online,
      activate(command) {
        const signal = owner.signal;
        if (!signal || signal.aborted) return;
        const previous = owner.work.get(id);
        if (previous && previous.step !== "busy") {
          if (previous.step !== "unknown") return;
          if (command && !previous.command) previous.command = command;
          previous.step = "checking";
          repaint();
          void verify(id, previous, signal);
          return;
        }
        if (!latest.current.online) {
          notify(latest.current.text.offline);
          return;
        }
        const op: Operation = { step: "writing", command };
        owner.work.set(id, op);
        repaint();
        void write(id, op, signal);
      },
    };
  }
  return {
    action,
  };
}
