import {
  type KeyboardEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { ContextPanelHeader } from "../channels/ContextPanelHeader.tsx";
import type {
  OwnPresence,
  OwnPresenceSource,
} from "../channels/use-own-presence.ts";
import { workspaceCopy } from "../channels/workspace-copy.ts";
import { directoryProblem } from "../mattermost/account-directory-error.ts";
import type { OwnPresenceChoice } from "../mattermost/account-presence.ts";
import type { EntryLanguage } from "./language.ts";

export const presenceMenuCopy = {
  en: {
    title: "Presence",
    duration: "Duration",
    times: ["30 minutes", "1 hour", "4 hours", "Until I turn it off"],
    enable: "Turn on",
    back: "Back",
    close: "Close",
    cancelDuration: "Cancel",
    confirm: "Change status",
    warning: "Changing your status will turn off automatic replies.",
    cancel: "Keep Out of Office",
    pending: "Updating status…",
    failed: "Couldn’t change your status. Try again.",
    unavailable: "Presence is unavailable.",
  },
  ru: {
    title: "Статус присутствия",
    duration: "Длительность",
    times: ["30 минут", "1 час", "4 часа", "До отключения"],
    enable: "Включить",
    back: "Назад",
    close: "Закрыть",
    cancelDuration: "Отмена",
    confirm: "Сменить статус",
    warning: "При смене статуса автоматические ответы отключатся.",
    cancel: "Оставить «Вне офиса»",
    pending: "Меняем статус…",
    failed: "Не удалось изменить статус. Попробуйте ещё раз.",
    unavailable: "Статус присутствия недоступен.",
  },
} as const;
const durations = [30, 60, 240, 0] as const;
const choices = ["online", "away", "dnd", "invisible"] as const;

export function OwnPresenceMenu({
  current,
  observer,
  language,
  back,
  close,
}: {
  current: OwnPresence | undefined;
  observer: OwnPresenceSource["observer"];
  language: EntryLanguage;
  back: () => void;
  close: () => void;
}) {
  const text = presenceMenuCopy[language];
  const labels = workspaceCopy[language].presence;
  const [step, setStep] = useState<"list" | "duration" | "confirm">("list");
  const [minutes, setMinutes] = useState(60);
  const [confirm, setConfirm] = useState<OwnPresenceChoice["status"]>("online");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const pending = useRef<AbortController>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const duration = useRef<HTMLSelectElement>(null);
  const options = useRef<HTMLUListElement>(null);
  const lastChoice = useRef<(typeof choices)[number]>(null);
  const automaticFocus = useRef<HTMLButtonElement>(null);
  const movedFocus = useRef(false);
  const title = useId();
  const currentChoice = choices.find((status) => status === current);
  const available = Boolean(current);
  useLayoutEffect(() => {
    const node = dialog.current;
    node?.showModal();
    return () => node?.close();
  }, []);
  useLayoutEffect(() => {
    if (step === "list") return;
    automaticFocus.current = null;
    movedFocus.current = false;
    (step === "duration" && duration.current && !duration.current.disabled
      ? duration.current
      : heading.current
    )?.focus({ preventScroll: true });
  }, [step]);
  useLayoutEffect(() => {
    if (step !== "list" || movedFocus.current) return;
    const status = lastChoice.current ?? currentChoice ?? "online";
    const target = options.current?.querySelector<HTMLButtonElement>(
      `[data-status="${status}"]`,
    );
    automaticFocus.current = target ?? null;
    target?.focus({ preventScroll: true });
  }, [step, currentChoice]);
  useLayoutEffect(() => {
    if (!available) setBusy(false);
    return () => {
      pending.current?.abort();
      pending.current = null;
    };
  }, [available]);
  function abortPending() {
    if (pending.current) {
      pending.current.abort();
      pending.current = null;
      setBusy(false);
    }
  }
  function goBack() {
    abortPending();
    setFailed(false);
    if (step === "list") back();
    else setStep(step === "confirm" && confirm === "dnd" ? "duration" : "list");
  }
  function closeMenu() {
    abortPending();
    close();
  }
  function keepOutOfOffice() {
    abortPending();
    setFailed(false);
    setStep("list");
  }
  function canChoose() {
    return (
      available &&
      !pending.current &&
      navigator.onLine &&
      document.visibilityState === "visible"
    );
  }
  async function save(status: OwnPresenceChoice["status"], consent = false) {
    if (!canChoose()) return;
    setFailed(false);
    if (current === "ooo" && !consent) {
      setConfirm(status);
      setStep("confirm");
      return;
    }
    const choice: OwnPresenceChoice =
      status === "dnd"
        ? {
            status,
            dndEndTime:
              minutes === 0 ? 0 : Math.floor(Date.now() / 1000) + minutes * 60,
          }
        : { status };
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    try {
      await observer.setOwn(choice, controller.signal);
      if (!controller.signal.aborted) close();
    } catch (error) {
      if (!controller.signal.aborted) {
        const issue = directoryProblem(error);
        if (issue !== "session" && issue !== "unauthorized") setFailed(true);
      }
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setBusy(false);
      }
    }
  }

  function navigateOptions(event: KeyboardEvent<HTMLUListElement>) {
    if (!(event.target instanceof HTMLButtonElement)) return;
    const buttons = [...event.currentTarget.querySelectorAll("button")];
    const index = buttons.indexOf(event.target);
    if (index < 0) return;
    const move =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? buttons.length - 1
          : event.key === "ArrowUp"
            ? (index + buttons.length - 1) % buttons.length
            : event.key === "ArrowDown"
              ? (index + 1) % buttons.length
              : undefined;
    if (move === undefined) return;
    event.preventDefault();
    buttons[move].focus();
  }

  const feedback = !available ? (
    <p role="status">{text.unavailable}</p>
  ) : busy ? (
    <p role="status">{text.pending}</p>
  ) : failed ? (
    <p role="alert">{text.failed}</p>
  ) : null;
  return (
    <dialog
      ref={dialog}
      className={
        step === "confirm"
          ? "workspace-account-menu workspace-presence-confirm"
          : "workspace-presence-menu modal-layout"
      }
      data-step={step}
      aria-labelledby={title}
      onFocusCapture={() => {
        if (
          automaticFocus.current &&
          document.activeElement !== automaticFocus.current
        )
          movedFocus.current = true;
      }}
      onCancel={(event) => {
        event.preventDefault();
        goBack();
      }}
    >
      {step === "confirm" ? (
        <h1 id={title} ref={heading} tabIndex={-1}>
          {text.confirm}
        </h1>
      ) : (
        <ContextPanelHeader
          id={title}
          heading={heading}
          title={step === "duration" ? labels.dnd : text.title}
          dialog
          back={{ label: text.back, run: goBack }}
          close={{ label: text.close, run: closeMenu, compact: true }}
        />
      )}
      {step === "list" ? (
        <ul className="modal-scroll" ref={options} onKeyDown={navigateOptions}>
          {choices.map((status) => (
            <li key={status}>
              <button
                type="button"
                data-status={status}
                aria-current={current === status ? "true" : undefined}
                aria-disabled={!available || busy || undefined}
                onClick={() => {
                  if (!canChoose()) return;
                  lastChoice.current = status;
                  if (status === "dnd") {
                    setMinutes(60);
                    setFailed(false);
                    setStep("duration");
                  } else void save(status === "invisible" ? "offline" : status);
                }}
              >
                <svg
                  aria-hidden="true"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.65"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  {current === status ? (
                    <path d="m5 12 4 4L19 6" />
                  ) : (
                    <>
                      <circle cx="12" cy="8" r="3.5" />
                      <path d="M5 21v-2a4 4 0 0 1 4-4h6a4 4 0 0 1 4 4v2" />
                    </>
                  )}
                </svg>
                <span>{labels[status]}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : step === "duration" ? (
        <form
          className="modal-form"
          onSubmit={(event) => {
            event.preventDefault();
            void save("dnd");
          }}
        >
          <div className="modal-scroll workspace-presence-fields">
            <label>
              {text.duration}
              <select
                ref={duration}
                value={minutes}
                onChange={(event) => setMinutes(Number(event.target.value))}
                disabled={!available || busy}
              >
                {durations.map((value, i) => (
                  <option key={value} value={value}>
                    {text.times[i]}
                  </option>
                ))}
              </select>
            </label>
            {feedback}
          </div>
          <footer>
            <button type="button" className="entry-secondary" onClick={goBack}>
              {text.cancelDuration}
            </button>
            <button
              className="entry-primary"
              type="submit"
              aria-disabled={!available || busy || undefined}
            >
              {text.enable}
            </button>
          </footer>
        </form>
      ) : (
        <>
          <p>{text.warning}</p>
          <button
            className="entry-primary"
            type="button"
            disabled={!available || busy}
            onClick={() => void save(confirm, true)}
          >
            {text.confirm}
          </button>
          <button
            type="button"
            className="entry-secondary"
            onClick={keepOutOfOffice}
          >
            {text.cancel}
          </button>
          {feedback}
        </>
      )}
      {step === "list" && feedback}
    </dialog>
  );
}
