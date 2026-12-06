import {
  type RefObject,
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { EntryLanguage } from "../entry/language.ts";
import type { resolveComposerSubmission } from "./composer-submission.ts";
import type { MentionConfirmation } from "./DraftPostConfirmation.tsx";
import {
  type ActionFeedback,
  draftActionFeedback,
} from "./draft-action-feedback.ts";
import { draftCopy } from "./draft-copy.ts";
import type { SubmitDraftFiles } from "./draft-editor.ts";
import type { VisibleDraft } from "./open-visible-draft.ts";
import { PrivateMessages } from "./PrivateSystemMessages.tsx";
import {
  prepareVisiblePost,
  type VisiblePostContext,
} from "./prepare-visible-post.ts";
import type { PendingCommandAction } from "./resolve-pending-command.ts";
import { workspaceFailure } from "./workspace-data.ts";

type PreparedDraft = NonNullable<
  Awaited<ReturnType<VisibleDraft["prepareSubmission"]>>
>;
type Route = Awaited<ReturnType<typeof resolveComposerSubmission>>;
type OtherRoute = Exclude<Route, { kind: "post" }>;
export type DraftSendContext = {
  acceptedReply?: (postId: string, pendingId?: string) => void;
  signal?: AbortSignal;
  post: VisiblePostContext;
  resolveAttempt: (
    place: VisibleDraft["location"],
    revision: string,
    action: PendingCommandAction,
  ) => Promise<ActionFeedback>;
  route: (
    message: string,
    signal: AbortSignal,
    hasAttachments: boolean,
  ) => Promise<Route>;
  performOther: (
    route: OtherRoute,
    prepared: PreparedDraft & {
      revision: string;
      opener: HTMLTextAreaElement | null;
      announce?: (text: string) => void;
    },
    signal: AbortSignal,
  ) => Promise<ActionFeedback>;
};
type ActiveSend = {
  controller: AbortController;
  confirmPost?: PreparedDraft;
  awaitingDraftWrite?: boolean;
};

export function useDraftSend(
  editor: VisibleDraft,
  context: DraftSendContext | undefined,
  online: boolean,
  field: RefObject<HTMLTextAreaElement | null>,
  sessionIssue: (issue: "session" | "unauthorized") => void,
  report: (error: unknown, command?: boolean) => void,
  announce?: (message: string) => void,
  maxPostSize?: number,
  language: EntryLanguage = "en",
) {
  const personal = useContext(PrivateMessages);
  const active = useRef<ActiveSend | null>(null);
  const [feedback, setFeedback] = useState<ActionFeedback | null>(null);
  const [oversized, setOversized] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [runningCommand, setRunningCommand] = useState(false);
  const [confirmation, setConfirmation] = useState<MentionConfirmation | null>(
    null,
  );
  const cancel = useCallback(() => {
    active.current?.controller.abort();
    active.current = null;
    setConfirmation(null);
    setBusy(false);
    setRunningCommand(false);
  }, []);
  useLayoutEffect(
    () => () => {
      active.current?.controller.abort();
      active.current = null;
    },
    [],
  );
  const canSend = context !== undefined;
  useLayoutEffect(() => {
    if (!canSend || (!online && !active.current?.awaitingDraftWrite)) cancel();
  }, [canSend, online, cancel]);
  useLayoutEffect(
    () =>
      editor.subscribe(() => {
        const offered = active.current?.confirmPost;
        if (offered && !offered.isCurrent()) cancel();
      }),
    [editor, cancel],
  );
  function focus() {
    field.current?.focus({ preventScroll: true });
  }
  function ownedSignal(controller: AbortController) {
    return context?.signal
      ? AbortSignal.any([controller.signal, context.signal])
      : controller.signal;
  }
  function finish(controller: AbortController) {
    if (active.current?.controller !== controller) return;
    active.current = null;
    setBusy(false);
    setRunningCommand(false);
    setConfirmation(null);
  }
  async function post(prepared: PreparedDraft) {
    const input = field.current;
    const result = await prepared.submitPost();
    if (result.kind === "sending") {
      const stillVisible = () => input?.isConnected && field.current === input;
      void result.completion.then(
        (outcome) => {
          if (outcome.kind === "accepted" && outcome.post.id && stillVisible())
            context?.acceptedReply?.(outcome.post.id, result.post?.pendingId);
          if (outcome.kind === "unauthorized" && stillVisible())
            sessionIssue("unauthorized");
        },
        (error: unknown) => {
          if (stillVisible()) report(error);
        },
      );
    }
  }
  async function begin(
    message?: string,
    textRevision?: string,
    submitFiles?: SubmitDraftFiles,
    publishRecalled = false,
  ) {
    if (!context || active.current || !online || context.signal?.aborted)
      return;
    const opener = field.current;
    if (message !== undefined && message !== editor.getSnapshot().message)
      editor.edit(message);
    setFeedback(null);
    announce?.("");
    const controller = new AbortController();
    const signal = ownedSignal(controller);
    const action: ActiveSend = { controller };
    active.current = action;
    let command = false;
    setBusy(true);
    try {
      const prepared = await editor.prepareSubmission(signal, submitFiles);
      if (!prepared?.isCurrent() || signal.aborted) return;
      if (textRevision !== undefined && prepared.revision !== textRevision)
        return;
      const route =
        textRevision === undefined && !publishRecalled
          ? await context.route(
              prepared.message,
              signal,
              prepared.hasAttachments,
            )
          : ({ kind: "post" } as const);
      if (!prepared.isCurrent() || signal.aborted) return;
      if (route.kind !== "post") {
        if (prepared.revision === null) return;
        command = true;
        action.awaitingDraftWrite = route.kind === "command";
        setRunningCommand(route.kind === "command");
        const answer = await context.performOther(
          route,
          { ...prepared, revision: prepared.revision, opener, announce },
          signal,
        );
        if (!signal.aborted) {
          present(answer);
          await refreshAfter(answer, signal);
        }
        return;
      }
      if (maxPostSize !== undefined && prepared.message.length > maxPostSize) {
        setOversized(prepared.message);
        return;
      }
      const decision = await prepareVisiblePost(
        context.post,
        prepared.message,
        signal,
      );
      if (!prepared.isCurrent() || signal.aborted) return;
      if (decision.kind !== "ready") {
        report("mention_policy_unavailable");
        return;
      }
      if (decision.confirmation) {
        action.confirmPost = prepared;
        setConfirmation(decision.confirmation);
      } else await post(prepared);
    } catch (error) {
      if (!signal.aborted) report(error, command);
    } finally {
      if (!action.confirmPost) finish(controller);
    }
  }
  function present(feedback: ActionFeedback) {
    if (feedback.kind === "command") {
      const answer = feedback.answer;
      if (answer.kind !== "attemptNotSaved") setFeedback(feedback);
      if (
        answer.kind === "unconfirmed" ||
        (answer.kind === "conflict" && answer.draft.commandPending)
      ) {
        announce?.(draftActionFeedback(feedback, language));
        return;
      }
      if (
        answer.kind === "answered" &&
        answer.result.kind === "unknownCommand" &&
        answer.settlement === "saved"
      ) {
        announce?.(draftActionFeedback(feedback, language));
        return;
      }
    }
    const text = draftActionFeedback(feedback, language);
    if (text) {
      const answer = feedback.kind === "command" ? feedback.answer : undefined;
      const attempt =
        answer?.kind === "answered"
          ? answer.attemptRevision
          : answer?.kind === "attemptNotSaved"
            ? answer.revision
            : undefined;
      personal?.add(editor.location, text, true, attempt);
      announce?.(text);
    }
  }
  async function refreshAfter(feedback: ActionFeedback, signal: AbortSignal) {
    try {
      await editor.refresh();
    } catch (error) {
      if (signal.aborted) return;
      const issue = workspaceFailure(error, "storage");
      if (issue === "session" || issue === "unauthorized") {
        sessionIssue(issue);
        return;
      }
      const answer = feedback.kind === "command" ? feedback.answer : null;
      const known = answer?.kind === "answered";
      const message = known
        ? draftCopy[language].answeredDraftReadFailed
        : draftCopy[language].draftReadFailed;
      const text =
        known &&
        answer.result.kind === "unknownCommand" &&
        answer.settlement === "saved"
          ? draftCopy[language].unknownCommand + "\n\n" + message
          : message;
      personal?.add(
        editor.location,
        text,
        true,
        known ? answer.attemptRevision : undefined,
      );
      announce?.(message);
    }
  }
  async function resolveAttempt(
    action: PendingCommandAction,
    revision: string,
  ) {
    if (
      !context ||
      active.current ||
      (action === "repeat" && !online) ||
      context.signal?.aborted
    )
      return;
    const state = editor.getSnapshot();
    if (
      !state.stored.commandPending ||
      state.stored.revision !== revision ||
      state.conflict ||
      state.message !== state.stored.message
    )
      return;
    const controller = new AbortController();
    const signal = ownedSignal(controller);
    active.current = { controller, awaitingDraftWrite: true };
    setBusy(true);
    setRunningCommand(action === "repeat");
    announce?.("");
    try {
      const result = await context.resolveAttempt(
        editor.location,
        revision,
        action,
      );
      if (!signal.aborted) {
        present(result);
        if (
          result.kind === "command" &&
          result.answer.kind === "answered" &&
          result.answer.result.kind === "unauthorized"
        )
          sessionIssue("unauthorized");
      }
      if (!signal.aborted) await refreshAfter(result, signal);
      if (!signal.aborted) focus();
    } catch (error) {
      if (!signal.aborted) {
        const issue = workspaceFailure(
          error,
          action === "repeat" ? "network" : "storage",
        );
        if (issue === "session" || issue === "unauthorized")
          sessionIssue(issue);
        else {
          const message =
            action === "repeat"
              ? draftCopy[language].commandFailed
              : draftCopy[language].saveFailed;
          personal?.add(editor.location, message, true, revision);
          announce?.(message);
        }
      }
    } finally {
      finish(controller);
    }
  }
  async function confirm() {
    const action = active.current;
    const prepared = action?.confirmPost;
    if (!action || !prepared) return;
    const { controller } = action;
    const signal = ownedSignal(controller);
    delete action.confirmPost;
    setConfirmation(null);
    try {
      if (prepared.isCurrent() && online) await post(prepared);
    } catch (error) {
      if (!signal.aborted) report(error);
    } finally {
      if (!signal.aborted) focus();
      finish(controller);
    }
  }
  return {
    begin,
    resolveAttempt,
    feedback,
    oversized,
    clearFeedback: () => {
      setFeedback(null);
      setOversized(null);
    },
    confirm,
    confirmation,
    busy,
    runningCommand,
    cancel,
    back() {
      cancel();
      focus();
    },
  };
}
