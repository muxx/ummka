import { useId, useLayoutEffect, useRef } from "react";
import type { ResetPrompt } from "../mattermost/history-reset";
import type { EntryLanguage } from "./language";

const copy = {
  ru: {
    title: "Удалить локальную историю?",
    who: "Вы вошли как",
    reason:
      "На этом компьютере пропала запись входа, которая открывала прежнюю историю.",
    loss: "Черновики, сохранённые только здесь, пропадут. Скачанные копии вложений тоже удалятся. Переписка на сервере сохранится.",
    cancel: "Отмена",
    confirm: "Удалить и войти",
    busy: "Завершаем операцию…",
    signed: "Вход уже выполнен",
    account: "Можно продолжить как",
    next: "Продолжить",
  },
  en: {
    title: "Delete local history?",
    who: "You signed in as",
    reason:
      "The saved sign-in that opened your history is missing from this computer.",
    loss: "Drafts saved only on this computer and downloaded copies of attachments will be deleted. Your messages on the server will be kept.",
    cancel: "Cancel",
    confirm: "Delete and sign in",
    busy: "Finishing…",
    signed: "Already signed in",
    account: "You can continue as",
    next: "Continue",
  },
};

export function HistoryResetCard({
  language,
  prompt,
  signedInUsername,
  warning,
  busy,
  onDecide,
  onContinue,
}: {
  language: EntryLanguage;
  prompt?: ResetPrompt;
  signedInUsername?: string;
  warning?: string;
  busy: boolean;
  onDecide: (confirm: boolean) => void;
  onContinue: () => void;
}) {
  const text = copy[language];
  const warningId = useId();
  const neutral = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    neutral.current?.focus();
  }, []);
  if (!prompt)
    return (
      <>
        <h1 className="entry-ordinary-title">{text.signed}</h1>
        {signedInUsername && (
          <p>
            {text.account} <bdi>@{signedInUsername}</bdi>.
          </p>
        )}
        {warning && (
          <p id={warningId} className="entry-error" role="alert">
            {warning}
          </p>
        )}
        <button
          className="entry-primary"
          aria-describedby={warning ? warningId : undefined}
          ref={neutral}
          type="button"
          aria-disabled={busy}
          onClick={onContinue}
        >
          {text.next}
        </button>
      </>
    );
  return (
    <>
      <h1 className="entry-ordinary-title">{text.title}</h1>
      <p className="entry-lead entry-reset-copy">
        {text.who} <bdi>@{prompt.username}</bdi>. {text.reason}
      </p>
      <p className="entry-lead entry-reset-copy">{text.loss}</p>
      <div className="entry-reset-actions">
        <button
          className="entry-secondary"
          ref={neutral}
          disabled={busy}
          type="button"
          onClick={() => onDecide(false)}
        >
          {text.cancel}
        </button>
        <button
          className="entry-primary"
          aria-disabled={busy}
          type="button"
          onClick={() => onDecide(true)}
        >
          {text.confirm}
        </button>
      </div>
      {busy && <p role="status">{text.busy}</p>}
    </>
  );
}
