import { useId, useLayoutEffect, useRef, useState } from "react";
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
  const [busy, setBusy] = useState(false),
    [failed, setFailed] = useState(false);
  const pending = useRef<AbortController>(null);
  const dialog = useRef<HTMLDialogElement>(null),
    heading = useRef<HTMLHeadingElement>(null);
  const [selected, setSelected] = useState(
    () => choices.find((status) => status === current) ?? "online",
  );
  const selectedButton = useRef<HTMLButtonElement>(null);
  const title = useId();
  const available = Boolean(current);
  useLayoutEffect(() => {
    const node = dialog.current;
    node?.showModal();
    return () => node?.close();
  }, []);
  useLayoutEffect(() => {
    if (step === "list" && selectedButton.current)
      selectedButton.current.focus({ preventScroll: true });
    else heading.current?.focus({ preventScroll: true });
  }, [step]);
  useLayoutEffect(() => {
    if (!available) setBusy(false);
    return () => {
      pending.current?.abort();
      pending.current = null;
    };
  }, [available]);
  function goBack() {
    if (pending.current) {
      pending.current.abort();
      pending.current = null;
      setBusy(false);
    }
    setFailed(false);
    if (step === "list") back();
    else setStep(step === "confirm" && confirm === "dnd" ? "duration" : "list");
  }
  async function save(status: OwnPresenceChoice["status"], consent = false) {
    if (
      !current ||
      pending.current ||
      !navigator.onLine ||
      document.visibilityState !== "visible"
    )
      return;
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
  return (
    <dialog
      ref={dialog}
      className="workspace-account-menu workspace-presence-menu"
      aria-labelledby={title}
      onCancel={(event) => {
        event.preventDefault();
        goBack();
      }}
    >
      <h1 id={title} ref={heading} tabIndex={-1}>
        {step === "duration"
          ? labels.dnd
          : step === "confirm"
            ? text.confirm
            : text.title}
      </h1>
      {step === "list" ? (
        <ul>
          {choices.map((status) => (
            <li key={status}>
              <button
                type="button"
                ref={status === selected ? selectedButton : undefined}
                aria-current={current === status ? "true" : undefined}
                aria-disabled={!available || busy}
                onClick={() => {
                  if (!available || pending.current) return;
                  setSelected(status);
                  if (status === "dnd") {
                    setFailed(false);
                    setStep("duration");
                  } else void save(status === "invisible" ? "offline" : status);
                }}
              >
                {labels[status]}
                {current === status && <span aria-hidden="true">✓</span>}
              </button>
            </li>
          ))}
        </ul>
      ) : step === "duration" ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void save("dnd");
          }}
        >
          <label>
            {text.duration}
            <select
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
          <button
            className="entry-primary"
            type="submit"
            disabled={!available || busy}
          >
            {text.enable}
          </button>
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
        </>
      )}
      <button type="button" className="entry-secondary" onClick={goBack}>
        {step === "confirm" ? text.cancel : text.back}
      </button>
      {!available && <p role="status">{text.unavailable}</p>}
      {busy && <p role="status">{text.pending}</p>}
      {failed && <p role="alert">{text.failed}</p>}
    </dialog>
  );
}
