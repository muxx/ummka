import { useId, useLayoutEffect, useRef } from "react";
import type { namedChannelNavigation } from "../channels/named-channel-navigation.ts";
import type { OwnPendingRequest } from "../mattermost/account-channel-join-request.ts";
import type { EntryLanguage } from "./language.ts";
import "./private-channel-access.css";

type Route = ReturnType<typeof namedChannelNavigation>;
export type RequestStep = Extract<
  Awaited<ReturnType<Route["inspectDestination"]>>,
  { kind: "requestAccess" }
>;
export type AccessAction =
  | Parameters<Route["changeRequest"]>[0]
  | { kind: "check" };
export type AccessStatus =
  | "reading"
  | "empty"
  | "pending"
  | "sending"
  | "withdrawing"
  | "checkedEmpty"
  | "withdrawn"
  | "submitRefused"
  | "withdrawRefused"
  | "submitUnconfirmed"
  | "withdrawUnconfirmed"
  | "readFailed"
  | "approving"
  | "approvalUnconfirmed";
export type AccessPrompt = {
  kind: "access";
  step: RequestStep;
  status: AccessStatus;
  pending: OwnPendingRequest | null;
  draft: string;
  previousMembership?: string;
  edit: (value: string) => void;
  answer?: (action: AccessAction) => void;
  reason?: string;
  dismissible: boolean;
  close: () => void;
};
const copy = {
  en: {
    back: "Back",
    close: "Close",
    cancel: "Cancel",
    submit: "Request access",
    submitAgain: "Request again",
    withdraw: "Withdraw request",
    check: "Check request",
    checkAgain: "Check again",
    reason: "Message (optional)",
    meta: (name: string) => `Team “${name}” · private channel`,
    note: "Your request will be reviewed before you can join the channel.",
    count: (n: number) => `${n} / 500 characters`,
    pending: (date: string) =>
      `Request submitted on ${date}. It’s awaiting review.`,
    offline:
      "You’re offline. You can send the request when you’re back online.",
    reading: "Checking access…",
    sending: "Sending request…",
    withdrawing: "Withdrawing request…",
    checkedEmpty: "No pending request was found.",
    withdrawn: "You withdrew the request.",
    submitRefused: (reason?: string) =>
      reason
        ? `Couldn’t send the request: ${reason}`
        : "The server declined the request.",
    withdrawRefused: (reason?: string) =>
      reason
        ? `Couldn’t withdraw the request: ${reason}`
        : "The server declined the withdrawal.",
    submitUnconfirmed: "It’s unclear whether the request was submitted.",
    withdrawUnconfirmed: "It’s unclear whether the request was withdrawn.",
    readFailed: "Couldn’t read the request.",
    approving: "Request approved. Checking membership…",
    approvalUnconfirmed: "Access hasn’t been confirmed yet.",
  },
  ru: {
    back: "Назад",
    close: "Закрыть",
    cancel: "Отмена",
    submit: "Запросить доступ",
    submitAgain: "Запросить снова",
    withdraw: "Отозвать заявку",
    check: "Проверить заявку",
    checkAgain: "Проверить снова",
    reason: "Сообщение (необязательно)",
    meta: (name: string) => `Команда «${name}» · закрытый канал`,
    note: "Заявку рассмотрят и решат, добавить ли вас.",
    count: (n: number) => `${n} / 500 символов`,
    pending: (date: string) => `Заявка отправлена ${date} и ждёт рассмотрения.`,
    offline: "Нет связи. Отправить можно, когда она вернётся.",
    reading: "Проверяем доступ…",
    sending: "Отправляем заявку…",
    withdrawing: "Отзываем заявку…",
    checkedEmpty: "Заявка на рассмотрении не найдена.",
    withdrawn: "Вы отозвали заявку.",
    submitRefused: (reason?: string) =>
      reason
        ? `Не отправили: ${reason}`
        : "Не отправили: сервер отклонил заявку.",
    withdrawRefused: (reason?: string) =>
      reason ? `Не отозвали: ${reason}` : "Сервер отклонил отзыв заявки.",
    submitUnconfirmed: "Неизвестно, отправлена ли заявка.",
    withdrawUnconfirmed: "Неизвестно, отозвана ли заявка.",
    readFailed: "Не удалось прочитать заявку.",
    approving: "Заявку одобрили. Проверяем участие…",
    approvalUnconfirmed: "Доступ ещё не подтвердился.",
  },
};

export function PrivateChannelAccess({
  prompt,
  language,
  online,
}: {
  prompt: AccessPrompt;
  language: EntryLanguage;
  online: boolean;
}) {
  const node = useRef<HTMLDialogElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const primary = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const titleId = useId(),
    statusId = useId(),
    countId = useId(),
    fieldLabelId = useId();
  const text = copy[language];
  const { status, pending, draft, answer, close, dismissible } = prompt;
  const length = Array.from(draft).length;
  const reading = status === "reading" || status === "approving";
  const sending = status === "sending";
  const withdrawing = status === "withdrawing";
  const editing =
    status === "empty" ||
    status === "checkedEmpty" ||
    status === "submitRefused";
  const unknown =
    status === "submitUnconfirmed" || status === "withdrawUnconfirmed";
  const check =
    unknown || status === "readFailed" || status === "approvalUnconfirmed";
  const waiting = status === "pending" || status === "withdrawRefused";
  const readOnly = !editing;
  const submit = editing || status === "withdrawn";
  const disabled =
    sending || withdrawing || (!online && !waiting) || (submit && length > 500);
  const primaryText = waiting
    ? text.close
    : check
      ? status === "approvalUnconfirmed"
        ? text.checkAgain
        : text.check
      : withdrawing
        ? text.withdraw
        : status === "withdrawn"
          ? text.submitAgain
          : text.submit;
  function summary() {
    if (status === "pending" && pending)
      return text.pending(
        new Intl.DateTimeFormat(language, {
          month: "long",
          day: "numeric",
        }).format(pending.createAt),
      );
    if (!online && submit) return text.offline;
    if (status === "submitRefused" || status === "withdrawRefused")
      return text[status](prompt.reason);
    if (status === "empty" || status === "pending") return "";
    return text[status];
  }
  useLayoutEffect(() => {
    const dialog = node.current;
    if (!dialog) return;
    dialog.showModal();
    const conversation = document.querySelector(".channels-conversation");
    function position() {
      if (conversation && dialog)
        dialog.style.setProperty(
          "--private-access-left",
          conversation.getBoundingClientRect().left + "px",
        );
    }
    position();
    const resize =
      typeof ResizeObserver !== "undefined" && new ResizeObserver(position);
    if (conversation && resize) resize.observe(conversation);
    return () => {
      if (resize) resize.disconnect();
      dialog.close();
    };
  }, []);
  useLayoutEffect(() => {
    const target =
      status === "empty"
        ? input.current
        : reading
          ? title.current
          : primary.current;
    target?.focus({ preventScroll: true });
  }, [status, reading]);

  return (
    <dialog
      ref={node}
      className="private-channel-access"
      aria-labelledby={titleId}
      aria-describedby={statusId}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      onKeyDown={(event) => {
        if (
          event.key === "Enter" &&
          event.repeat &&
          event.target !== input.current
        )
          event.preventDefault();
      }}
      onPointerDown={(event) => {
        if (event.target !== event.currentTarget || !dismissible) return;
        const bounds = event.currentTarget.getBoundingClientRect();
        if (
          event.clientX < bounds.left ||
          event.clientX > bounds.right ||
          event.clientY < bounds.top ||
          event.clientY > bounds.bottom
        )
          close();
      }}
    >
      <header>
        <button
          className="private-access-back"
          type="button"
          aria-label={text.back}
          disabled={!dismissible}
          onClick={close}
        >
          <svg aria-hidden="true" viewBox="0 0 24 24">
            <path d="M19 12H5m7-7-7 7 7 7" />
          </svg>
        </button>
        <h2 id={titleId} ref={title} tabIndex={-1}>
          {prompt.step.displayName}
        </h2>
        <button
          className="private-access-close"
          type="button"
          aria-label={text.close}
          disabled={!dismissible}
          onClick={close}
        >
          <svg aria-hidden="true" viewBox="0 0 24 24">
            <path d="m6 6 12 12m0-12L6 18" />
          </svg>
        </button>
      </header>
      <div className="private-access-content">
        {prompt.previousMembership && (
          <p className="private-access-note">{prompt.previousMembership}</p>
        )}
        <p className="private-access-meta">{text.meta(prompt.step.teamName)}</p>
        {prompt.step.purpose && (
          <p className="private-access-purpose">{prompt.step.purpose}</p>
        )}
        {status === "empty" && (
          <p className="private-access-note">{text.note}</p>
        )}
        {pending?.message && (
          <p className="private-access-message">{pending.message}</p>
        )}
        {(editing || sending || (status === "submitUnconfirmed" && draft)) && (
          <label>
            <span id={fieldLabelId}>{text.reason}</span>
            <textarea
              ref={input}
              rows={3}
              value={draft}
              readOnly={readOnly}
              aria-invalid={length > 500}
              aria-labelledby={fieldLabelId}
              aria-describedby={countId}
              onChange={(event) => prompt.edit(event.currentTarget.value)}
            />
            <span id={countId} className="private-access-count">
              {text.count(length)}
            </span>
          </label>
        )}
      </div>
      <footer>
        <p
          id={statusId}
          role="status"
          className={
            unknown ||
            status.endsWith("Refused") ||
            status === "readFailed" ||
            status === "approvalUnconfirmed"
              ? "private-access-error"
              : undefined
          }
        >
          {summary()}
        </p>
        <div className="private-access-actions">
          {!withdrawing && (
            <button
              type="button"
              disabled={!dismissible}
              aria-disabled={waiting && !online}
              onClick={() => {
                if (waiting && pending) {
                  if (online)
                    answer?.({ kind: "withdraw", requestId: pending.id });
                } else close();
              }}
            >
              {waiting
                ? text.withdraw
                : [
                      "withdrawn",
                      "withdrawUnconfirmed",
                      "approvalUnconfirmed",
                    ].includes(status)
                  ? text.close
                  : text.cancel}
            </button>
          )}
          {!reading && (
            <button
              ref={primary}
              className="private-access-primary"
              type="button"
              aria-disabled={disabled}
              aria-busy={sending || withdrawing || undefined}
              onClick={() => {
                if (disabled) return;
                if (waiting) close();
                else if (check) answer?.({ kind: "check" });
                else if (submit) answer?.({ kind: "submit", message: draft });
              }}
            >
              {primaryText}
            </button>
          )}
        </div>
      </footer>
    </dialog>
  );
}
