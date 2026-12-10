import { useId, useLayoutEffect, useRef } from "react";
import { isAndroid, isMobile } from "../build-platform.ts";
import { observeAnchoredMenu } from "../controls/anchored-menu.ts";
import { guardButtonActivation } from "../controls/button-activation.ts";
import {
  DialogCloseButton,
  PromptDialog,
  useModalDialog,
} from "../controls/WindowDialog.tsx";
import type { EntryLanguage } from "../entry/language.ts";
import { PanelState } from "./PanelState.tsx";
import { teamInviteRotationCopy } from "./team-invite-rotation-copy.ts";
import { useTeamInviteLink } from "./use-team-invite-link.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import "./team-invite-link-dialog.css";

export const teamInviteCopy = {
  en: {
    title: "Invite people",
    link: "Invite link",
    loading: "Loading the invite link…",
    unavailable: "This team has no active invite link.",
    checkingAccess: teamInviteRotationCopy.en.checkAccess,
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
    checkingAccess: teamInviteRotationCopy.ru.checkAccess,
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

export function TeamInviteLinkDialog({
  account,
  teamId,
  name,
  language,
  allowed,
  online,
  accessClosure,
  expectedLinks,
  invalidatedUrls,
  unverifiedUrl,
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
  accessClosure?: boolean;
  expectedLinks?: Map<string, string>;
  invalidatedUrls?: ReadonlySet<string>;
  unverifiedUrl?: string;
  opener: HTMLButtonElement;
  close: () => void;
  sessionIssue: (issue: "session" | "unauthorized") => void;
}) {
  const text = teamInviteCopy[language];
  const title = useId();
  const teamLabel = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const action = useRef<HTMLButtonElement>(null);
  const { shown, url, copyLink, feedback, retry, cancel } = useTeamInviteLink({
    account,
    teamId,
    allowed,
    online,
    accessClosure,
    expectedLinks,
    invalidatedUrls,
    unverifiedUrl,
    sessionIssue,
  });
  const canRetry = shown.kind === "failed";
  const copyLabel = isMobile && !isAndroid ? text.copy : text.copyLink;

  useModalDialog(dialog, isMobile ? heading : action, { preventScroll: true });
  useLayoutEffect(() => {
    const node = dialog.current;
    if (!node || isMobile) return;
    return observeAnchoredMenu(node, () => ({
      element: opener,
      align: "left",
    }));
  }, [opener]);

  function dismiss() {
    cancel();
    dialog.current?.close();
    close();
    if (opener.isConnected) opener.focus({ preventScroll: true });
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
          ref={action}
          type="button"
          className="form-action team-invite-link-action"
          data-tone="primary"
          aria-disabled={!url && !canRetry}
          onClick={() => {
            if (canRetry) retry();
            else void copyLink();
          }}
        >
          <span aria-hidden={canRetry}>{copyLabel}</span>
          <span aria-hidden={!canRetry}>{text.retry}</span>
        </button>
      }
    >
      <div className="team-invite-link-content">
        <section
          className="team-invite-link-details"
          aria-label={text.link}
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
            />
          )}
        </section>
        <div
          className="team-invite-link-feedback"
          data-error={feedback?.kind === "copyFailed" || undefined}
        >
          <span aria-hidden="true">{text.copyFailed}</span>
          <span role="status" aria-atomic="true">
            {feedback && (
              <span key={feedback.sequence}>{text[feedback.kind]}</span>
            )}
          </span>
        </div>
      </div>
    </PromptDialog>
  );
}
