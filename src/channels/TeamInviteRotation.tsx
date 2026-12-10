import {
  type RefObject,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { guardButtonActivation } from "../controls/button-activation.ts";
import { StableActionLabel } from "../controls/StableActionLabel.tsx";
import { PromptDialog, useModalDialog } from "../controls/WindowDialog.tsx";
import type { EntryLanguage } from "../entry/language.ts";
import {
  invalidateTeamInvitation,
  observeExpectedInvitation,
  type TeamInviteVerification,
} from "../entry/team-settings-verifications.ts";
import { revealInForm } from "./reveal-in-form.ts";
import { teamInviteRotationCopy } from "./team-invite-rotation-copy.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { workspaceFailure } from "./workspace-data.ts";

export type TeamInviteRotationAccount = Pick<
  WorkspaceConnection,
  "readTeamInviteLink" | "regenerateTeamInviteLink"
>;

export function TeamInviteRotation({
  account,
  verifications,
  invalidatedLinks,
  expectedLinks,
  teamId,
  language,
  online,
  blocked,
  accessClosure,
  scrollArea,
  onObservedLink,
  onWorking,
  sessionIssue,
}: {
  account: TeamInviteRotationAccount;
  verifications: Map<string, TeamInviteVerification>;
  invalidatedLinks: Map<string, Set<string>>;
  expectedLinks?: Map<string, string>;
  teamId: string;
  language: EntryLanguage;
  online: boolean;
  blocked: boolean;
  accessClosure: boolean;
  scrollArea: RefObject<HTMLDivElement | null>;
  onObservedLink: (link: string) => void;
  onWorking: (working: boolean) => void;
  sessionIssue: (issue: "session" | "unauthorized") => void;
}) {
  const text = teamInviteRotationCopy[language];
  const heading = useId();
  const primary = useRef<HTMLButtonElement>(null);
  const feedback = useRef<HTMLParagraphElement>(null);
  const request = useRef<AbortController | null>(null);
  const [url, setUrl] = useState<string | null>();
  const [working, setWorking] = useState(false);
  const [confirmation, setConfirmation] = useState(false);
  const [pending, setPending] = useState(() => verifications.get(teamId));
  const [message, setMessage] = useState(() => (pending ? text.unknown : ""));
  const disabled = !online || blocked || accessClosure || working;

  useLayoutEffect(() => {
    const area = scrollArea.current;
    const action = primary.current;
    const hint = feedback.current;
    if (
      online &&
      !working &&
      message &&
      area &&
      hint &&
      action &&
      action === area.ownerDocument.activeElement
    )
      revealInForm(area, hint, action);
  }, [message, online, scrollArea, working]);

  function readRefused() {
    setUrl(null);
    setMessage(text.denied);
  }

  function clearVerification() {
    verifications.delete(teamId);
    setPending(undefined);
  }

  function showLink(link: string | null) {
    setUrl(link);
    if (link) onObservedLink(link);
  }

  async function run(
    task: (signal: AbortSignal) => Promise<void>,
    manual = true,
  ) {
    if (!online || request.current || (manual && blocked)) return;
    const active = new AbortController();
    request.current = active;
    const { signal } = active;
    setWorking(true);
    if (manual) onWorking(true);
    try {
      await task(signal);
    } catch (error) {
      if (signal.aborted) return;
      const failure = workspaceFailure(error, "network");
      if (failure === "session" || failure === "unauthorized")
        sessionIssue(failure);
      else if (failure === "forbidden") readRefused();
      else setMessage(text.readFailed);
    } finally {
      if (request.current === active) request.current = null;
      if (!signal.aborted) {
        setWorking(false);
        if (manual) {
          onWorking(false);
          primary.current?.focus({ preventScroll: true });
        }
      }
    }
  }

  async function read(signal: AbortSignal, check?: TeamInviteVerification) {
    setMessage(text.reading);
    if (check) setUrl(undefined);
    const next = await account.readTeamInviteLink(teamId, signal);
    signal.throwIfAborted();
    if (check && !next) {
      setUrl(undefined);
      setMessage(text.readFailed);
      return;
    }
    if (
      next &&
      (next === check?.previous ||
        invalidatedLinks.get(teamId)?.has(next) ||
        !observeExpectedInvitation(expectedLinks, teamId, next))
    ) {
      setUrl(undefined);
      setMessage(text.checkAgain);
      return;
    }
    if (next && check)
      invalidateTeamInvitation(invalidatedLinks, teamId, check.previous);
    showLink(next);
    clearVerification();
    setMessage(
      !next
        ? text.empty
        : !check
          ? ""
          : next === check.previous
            ? text.same
            : text.changed,
    );
  }

  const initialRead = useEffectEvent(() => {
    if (!pending) void run((signal) => read(signal), false);
  });
  const release = useEffectEvent(() => onWorking(false));
  useEffect(() => {
    initialRead();
    return () => {
      request.current?.abort();
      request.current = null;
      release();
    };
  }, []);

  function rotate(previous: string) {
    return run(async (signal) => {
      const attempt = { previous };
      verifications.set(teamId, attempt);
      setPending(attempt);
      setMessage(text.rotating);
      const result = await account.regenerateTeamInviteLink(teamId, signal);
      signal.throwIfAborted();
      if (result.kind === "unauthorized") {
        clearVerification();
        setUrl(null);
        sessionIssue("unauthorized");
        return;
      }
      if (result.kind === "refused") {
        clearVerification();
        readRefused();
        return;
      }
      if (result.kind === "applied") {
        expectedLinks?.delete(teamId);
        if (result.url !== previous)
          invalidateTeamInvitation(invalidatedLinks, teamId, previous);
        showLink(result.url);
        clearVerification();
        setMessage(result.url === previous ? text.same : text.changed);
      } else setMessage(text.unknown);
    });
  }

  function activate() {
    if (disabled) return;
    if (pending) void run((signal) => read(signal, pending));
    else if (url) setConfirmation(true);
    else void run((signal) => read(signal));
  }

  function closeConfirmation() {
    setConfirmation(false);
    primary.current?.focus({ preventScroll: true });
  }

  const label = pending ? text.check : url ? text.rotate : text.retry;
  const showAction = Boolean(pending) || url !== null;
  return (
    <section className="team-invite-rotation" aria-labelledby={heading}>
      <h3 id={heading}>{text.heading}</h3>
      {showAction && (
        <button
          className="form-action team-invite-rotation__action"
          ref={primary}
          type="button"
          aria-busy={working || undefined}
          aria-disabled={disabled}
          onClick={activate}
          onKeyDown={(event) => guardButtonActivation(event, disabled)}
        >
          <StableActionLabel labels={[text.rotate, text.check, text.retry]}>
            {label}
          </StableActionLabel>
        </button>
      )}
      {!pending && !accessClosure && url && (
        <p dir="ltr" className="team-invite-rotation-link">
          {url}
        </p>
      )}
      <p ref={feedback} className="team-invite-rotation-status" role="status">
        {!online ? text.offline : accessClosure ? text.checkAccess : message}
      </p>
      {confirmation && url && (
        <RotationConfirmation
          text={text}
          close={closeConfirmation}
          confirm={() => {
            closeConfirmation();
            if (!disabled) void rotate(url);
          }}
        />
      )}
    </section>
  );
}

function RotationConfirmation({
  text,
  close,
  confirm,
}: {
  text: (typeof teamInviteRotationCopy)[EntryLanguage];
  close: () => void;
  confirm: () => void;
}) {
  const title = useId();
  const note = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  useModalDialog(dialog, cancel);
  function finish(next: () => void) {
    dialog.current?.close();
    next();
  }
  return createPortal(
    <PromptDialog
      ref={dialog}
      presentation="alert"
      className="team-invite-rotation-confirm"
      aria-labelledby={title}
      aria-describedby={note}
      onCancel={(event) => {
        event.preventDefault();
        event.stopPropagation();
        finish(close);
      }}
      onBackdropDismiss={() => finish(close)}
      heading={<h2 id={title}>{text.confirmTitle}</h2>}
      cancel={
        <button
          ref={cancel}
          type="button"
          className="form-action"
          onClick={() => finish(close)}
        >
          {text.cancel}
        </button>
      }
      action={
        <button
          type="button"
          className="form-action"
          data-tone="danger"
          onClick={() => finish(confirm)}
        >
          {text.confirm}
        </button>
      }
    >
      <div className="modal-scroll">
        <p id={note}>{text.confirmNote}</p>
      </div>
    </PromptDialog>,
    document.body,
  );
}
