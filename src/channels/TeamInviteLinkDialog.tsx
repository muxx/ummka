import {
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { isAndroid, isMobile } from "../build-platform.ts";
import { observeAnchoredMenu } from "../controls/anchored-menu.ts";
import { guardButtonActivation } from "../controls/button-activation.ts";
import {
  DialogCloseButton,
  PromptDialog,
  useModalDialog,
} from "../controls/WindowDialog.tsx";
import type { EntryLanguage } from "../entry/language.ts";
import { PanelRetry, PanelState } from "./PanelState.tsx";
import { copyToClipboard } from "./post-action-scope.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { workspaceFailure } from "./workspace-data.ts";
import "./team-invite-link-dialog.css";

export const teamInviteCopy = {
  en: {
    title: "Invite people",
    link: "Invite link",
    loading: "Loading the invite link…",
    unavailable: "This team has no active invite link.",
    denied: "You don’t have permission to invite people to this team.",
    offline: "Connect to the internet to get the invite link.",
    failed: "Couldn’t load the invite link.",
    retry: "Retry",
    close: "Close",
    cancel: "Cancel",
    copyLink: "Copy link",
    copy: "Copy",
    copied: "Link copied",
    copyFailed: "Couldn’t copy the link.",
  },
  ru: {
    title: "Пригласить людей",
    link: "Ссылка-приглашение",
    loading: "Читаем ссылку…",
    unavailable: "Для этой команды нет действующей ссылки.",
    denied: "У вас нет права приглашать в эту команду.",
    offline: "Подключитесь к сети, чтобы получить ссылку.",
    failed: "Не удалось прочитать ссылку.",
    retry: "Повторить",
    close: "Закрыть",
    cancel: "Отмена",
    copyLink: "Скопировать ссылку",
    copy: "Скопировать",
    copied: "Ссылка скопирована",
    copyFailed: "Не удалось скопировать ссылку.",
  },
};

type LinkState =
  | { kind: "loading" | "unavailable" | "denied" | "failed" | "offline" }
  | { kind: "ready"; url: string };

export function TeamInviteLinkDialog({
  account,
  teamId,
  name,
  language,
  allowed,
  online,
  opener,
  close,
  sessionIssue,
}: {
  account: Pick<WorkspaceConnection, "readTeamInviteLink">;
  teamId: string;
  name: string;
  language: EntryLanguage;
  allowed: boolean;
  online: boolean;
  opener: HTMLButtonElement;
  close: () => void;
  sessionIssue: (issue: "session" | "unauthorized") => void;
}) {
  const text = teamInviteCopy[language];
  const title = useId();
  const teamLabel = useId();
  const linkLabel = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const copy = useRef<HTMLButtonElement>(null);
  const read = useRef<AbortController | null>(null);
  const copying = useRef<AbortSignal | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<LinkState>({ kind: "loading" });
  const [feedback, setFeedback] = useState<"copied" | "copyFailed" | null>(
    null,
  );
  const onSessionIssue = useEffectEvent(sessionIssue);
  const shown: LinkState = !allowed
    ? { kind: "denied" }
    : !online
      ? { kind: "offline" }
      : state;
  const url = shown.kind === "ready" ? shown.url : null;

  useModalDialog(dialog, isMobile ? heading : copy, { preventScroll: true });
  useLayoutEffect(() => {
    const node = dialog.current;
    if (!node || isMobile) return;
    return observeAnchoredMenu(node, () => ({
      element: opener,
      align: "left",
    }));
  }, [opener]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Retry starts a fresh signed read for the same team.
  useLayoutEffect(() => {
    setState({ kind: "loading" });
    setFeedback(null);
    if (!allowed || !online) return;
    const controller = new AbortController();
    read.current = controller;
    const { signal } = controller;
    void account.readTeamInviteLink(teamId, signal).then(
      (link) => {
        if (!signal.aborted)
          setState(
            link ? { kind: "ready", url: link } : { kind: "unavailable" },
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
  }, [account, allowed, online, teamId, attempt]);

  function dismiss() {
    read.current?.abort();
    dialog.current?.close();
    close();
    if (opener.isConnected) opener.focus({ preventScroll: true });
  }

  async function copyLink() {
    const signal = read.current?.signal;
    if (!url || !signal || copying.current === signal) return;
    const current = () => !signal.aborted;
    copying.current = signal;
    try {
      if ((await copyToClipboard(url, current)) && current())
        setFeedback("copied");
    } catch {
      if (current()) setFeedback("copyFailed");
    } finally {
      if (copying.current === signal) copying.current = null;
    }
  }

  return (
    <PromptDialog
      ref={dialog}
      className="team-invite-link-dialog"
      aria-labelledby={title}
      aria-describedby={teamLabel}
      onCancel={(event) => {
        event.preventDefault();
        dismiss();
      }}
      onBackdropDismiss={dismiss}
      onKeyDown={(event) => {
        if (event.target instanceof HTMLButtonElement)
          guardButtonActivation(event);
      }}
      heading={
        <h2 ref={heading} tabIndex={-1}>
          <span id={title}>{text.title}</span>
          <small id={teamLabel} title={name}>
            {name}
          </small>
        </h2>
      }
      close={
        !isMobile && (
          <DialogCloseButton
            className="channels-icon-action"
            label={text.close}
            onClick={dismiss}
          />
        )
      }
      cancel={
        isMobile && (
          <button type="button" className="form-action" onClick={dismiss}>
            {text.cancel}
          </button>
        )
      }
      action={
        <button
          ref={copy}
          type="button"
          className="form-action"
          data-tone="primary"
          aria-disabled={!url}
          onClick={() => void copyLink()}
        >
          {isMobile && !isAndroid ? text.copy : text.copyLink}
        </button>
      }
    >
      <div className="modal-scroll team-invite-link-content">
        <h3 id={linkLabel}>{text.link}</h3>
        <section
          className="team-invite-link-details"
          aria-labelledby={linkLabel}
          tabIndex={url ? 0 : undefined}
        >
          {shown.kind === "ready" ? (
            <p dir="ltr" className="team-invite-link-address">
              {shown.url}
            </p>
          ) : (
            <PanelState
              variant={
                shown.kind === "loading"
                  ? "pending"
                  : shown.kind === "failed"
                    ? "error"
                    : "empty"
              }
              role="status"
              message={text[shown.kind]}
              quiet
              action={
                shown.kind === "failed" && (
                  <PanelRetry
                    onClick={() => {
                      copy.current?.focus({ preventScroll: true });
                      setAttempt((value) => value + 1);
                    }}
                  >
                    {text.retry}
                  </PanelRetry>
                )
              }
            />
          )}
        </section>
        <p
          className="team-invite-link-feedback"
          role="status"
          data-error={feedback === "copyFailed" || undefined}
        >
          {feedback && allowed && online ? text[feedback] : null}
        </p>
      </div>
    </PromptDialog>
  );
}
