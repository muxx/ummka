import {
  type KeyboardEvent,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { ResponseError } from "../../vendor/mattermost/index.js";
import { ContextPanelHeader } from "../channels/ContextPanelHeader.tsx";
import {
  currentBadge,
  type OwnPresence,
  type OwnPresenceSource,
} from "../channels/use-own-presence.ts";
import { workspaceCopy } from "../channels/workspace-copy.ts";
import { WindowDialog } from "../controls/WindowDialog.tsx";
import { WindowSelect } from "../controls/WindowSelect.tsx";
import { directoryProblem } from "../mattermost/account-directory-error.ts";
import type { OwnPresenceChoice } from "../mattermost/account-presence.ts";
import type { EntryLanguage } from "./language.ts";
import {
  confirmationCopy,
  confirmsChoice,
  type PresenceRow,
} from "./own-presence-confirmation.ts";

export const presenceMenuCopy = {
  en: {
    title: "Presence",
    duration: "Duration",
    times: ["30 minutes", "1 hour", "4 hours", "Until I turn it off"],
    enable: "Turn on",
    back: "Back",
    close: "Close",
    cancelDuration: "Cancel",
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
    pending: "Меняем статус…",
    failed: "Не удалось изменить статус. Попробуйте ещё раз.",
    unavailable: "Статус присутствия недоступен.",
  },
} as const;
const durations = [30, 60, 240, 0] as const;
const choices = ["online", "away", "dnd", "invisible"] as const;
type Confirmation = {
  choice: OwnPresenceChoice;
  state: "confirm" | "denied" | "unknown" | "previous";
};

export function OwnPresenceMenu({
  current,
  ownerId,
  connected,
  observer,
  language,
  announce,
  back,
  close,
}: {
  current: OwnPresence | undefined;
  ownerId: string;
  connected: boolean;
  observer: OwnPresenceSource["observer"];
  language: EntryLanguage;
  announce: (value: string) => void;
  back: () => void;
  close: () => void;
}) {
  const text = presenceMenuCopy[language];
  const confirmation = confirmationCopy[language];
  const labels = workspaceCopy[language].presence;
  const [page, setPage] = useState<"list" | "duration">("list");
  const [plan, setPlan] = useState<Confirmation>();
  const [minutes, setMinutes] = useState(60);
  const [inFlight, setInFlight] = useState<"write" | "read">();
  const [failed, setFailed] = useState(false);
  const pending = useRef<AbortController>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const durationField = useRef<HTMLDivElement>(null);
  const durationApply = useRef<HTMLButtonElement>(null);
  const safe = useRef<HTMLButtonElement>(null);
  const apply = useRef<HTMLButtonElement>(null);
  const returnToDuration = useRef(false);
  const options = useRef<HTMLUListElement>(null);
  const lastChoice = useRef<(typeof choices)[number]>(null);
  const automaticFocus = useRef<HTMLButtonElement>(null);
  const movedFocus = useRef(false);
  const title = useId();
  const currentChoice = choices.find((status) => status === current);
  const available = Boolean(current);
  const live = connected && document.visibilityState === "visible";
  const busy = inFlight !== undefined;
  const step = plan ? "confirm" : page;
  const locked = step === "confirm" && busy;
  const latest = current ? observer.get(ownerId) : undefined;
  const other = plan && !busy && latest?.status !== "ooo" ? latest : undefined;
  const changed = Boolean(other);
  const alreadyApplied = Boolean(
    plan && other && confirmsChoice(other, plan.choice),
  );

  useLayoutEffect(() => {
    const node = dialog.current;
    node?.showModal();
    return () => {
      pending.current?.abort();
      pending.current = null;
      node?.close();
    };
  }, []);
  useLayoutEffect(() => {
    if (step !== "duration") return;
    automaticFocus.current = null;
    movedFocus.current = false;
    const target = returnToDuration.current
      ? durationApply.current
      : durationField.current?.querySelector<HTMLButtonElement>(
          'button[aria-haspopup="listbox"]',
        );
    returnToDuration.current = false;
    (target ?? heading.current)?.focus({ preventScroll: true });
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
    if (step !== "confirm") return;
    automaticFocus.current = null;
    movedFocus.current = false;
    const target =
      changed || plan?.state === "confirm" ? safe.current : apply.current;
    target?.focus({ preventScroll: true });
  }, [step, plan?.state, changed]);
  useLayoutEffect(() => {
    if (live && (available || step === "confirm")) return;
    if (!pending.current) return;
    pending.current.abort();
    pending.current = null;
    setInFlight(undefined);
    if (inFlight === "write")
      setPlan((previous) => previous && { ...previous, state: "unknown" });
  }, [live, available, step, inFlight]);

  const confirmObserved = useEffectEvent(() => {
    if (other) complete(other, true);
  });
  useLayoutEffect(() => {
    if (alreadyApplied) confirmObserved();
  }, [alreadyApplied]);

  function abortPending() {
    if (pending.current) {
      pending.current.abort();
      pending.current = null;
      setInFlight(undefined);
    }
  }
  function goBack() {
    if (plan && pending.current) return;
    abortPending();
    setFailed(false);
    if (plan) {
      returnToDuration.current = page === "duration";
      setPlan(undefined);
    } else if (page === "list") back();
    else setPage("list");
  }
  function closeMenu() {
    if (plan && pending.current) return;
    abortPending();
    close();
  }
  function canConnect() {
    return (
      live &&
      !pending.current &&
      navigator.onLine &&
      document.visibilityState === "visible"
    );
  }
  function choose(status: OwnPresenceChoice["status"]) {
    if (!available || !canConnect()) return;
    setFailed(false);
    const choice: OwnPresenceChoice =
      status === "dnd"
        ? {
            status,
            dndEndTime:
              minutes === 0 ? 0 : Math.floor(Date.now() / 1000) + minutes * 60,
          }
        : { status };
    if (current === "ooo") setPlan({ choice, state: "confirm" });
    else void send(choice);
  }
  function begin(operation: "write" | "read") {
    const controller = new AbortController();
    pending.current = controller;
    setInFlight(operation);
    return controller;
  }
  function end(controller: AbortController) {
    if (pending.current === controller) {
      pending.current = null;
      setInFlight(undefined);
    }
  }
  function complete(row: PresenceRow, outOfOffice: boolean) {
    const badge = currentBadge(row);
    if (outOfOffice && badge) announce(confirmation.success(labels[badge]));
    close();
  }
  function confirmationState(state: Confirmation["state"]) {
    setPlan((previous) => previous && { ...previous, state });
  }
  async function send(choice: OwnPresenceChoice) {
    if (!available || !canConnect()) return;
    const controller = begin("write");
    try {
      const updated = await observer.setOwn(choice, controller.signal);
      if (!controller.signal.aborted) complete(updated, Boolean(plan));
    } catch (error) {
      if (!controller.signal.aborted) {
        const refused =
          error instanceof ResponseError && error.response.status === 403;
        const issue = directoryProblem(error);
        if (issue !== "session" && issue !== "unauthorized") {
          if (plan) confirmationState(refused ? "denied" : "unknown");
          else setFailed(true);
        }
      }
    } finally {
      end(controller);
    }
  }
  async function verify(choice: OwnPresenceChoice) {
    if (!canConnect()) return;
    const controller = begin("read");
    try {
      const checked = await observer.refreshOwn(controller.signal);
      if (controller.signal.aborted) return;
      if (confirmsChoice(checked, choice)) complete(checked, true);
      else if (checked.status === "ooo") confirmationState("previous");
    } catch (error) {
      if (!controller.signal.aborted) directoryProblem(error);
    } finally {
      end(controller);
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

  const durationDisabled = !available || !live || busy;
  const feedback =
    step === "duration" && !live ? (
      <p role="status">{confirmation.offline}</p>
    ) : !available ? (
      <p role="status">{text.unavailable}</p>
    ) : busy ? (
      <p role="status">{text.pending}</p>
    ) : failed ? (
      <p role="alert">{text.failed}</p>
    ) : null;
  return (
    <WindowDialog
      presentation={step === "confirm" ? "alert" : "actions"}
      ref={dialog}
      className="workspace-presence-menu modal-layout"
      data-step={step}
      aria-labelledby={title}
      onBackdropDismiss={closeMenu}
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
      <ContextPanelHeader
        id={title}
        heading={heading}
        title={
          plan
            ? other
              ? confirmation.changedTitle
              : confirmation.title
            : page === "duration"
              ? labels.dnd
              : text.title
        }
        dialog
        back={{ label: text.back, run: goBack, disabled: locked }}
        close={{
          label: text.close,
          run: closeMenu,
          compact: true,
          disabled: locked,
        }}
      />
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
                  if (!available || !canConnect()) return;
                  lastChoice.current = status;
                  if (status === "dnd") {
                    setMinutes(60);
                    setFailed(false);
                    setPage("duration");
                  } else choose(status === "invisible" ? "offline" : status);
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
            choose("dnd");
          }}
        >
          <div
            className="modal-scroll workspace-presence-fields"
            ref={durationField}
          >
            <WindowSelect
              label={text.duration}
              value={String(minutes)}
              options={durations.map((value, index) => ({
                value: String(value),
                label: text.times[index],
              }))}
              onChange={(value) => setMinutes(Number(value))}
              disabled={durationDisabled}
            />
            {feedback}
          </div>
          <footer>
            <button type="button" className="entry-secondary" onClick={goBack}>
              {text.cancelDuration}
            </button>
            <button
              className="entry-primary"
              ref={durationApply}
              type="submit"
              aria-disabled={durationDisabled || undefined}
            >
              {text.enable}
            </button>
          </footer>
        </form>
      ) : (
        plan && renderConfirmation(plan)
      )}
      {step === "list" && feedback}
    </WindowDialog>
  );

  function renderConfirmation({ choice, state }: Confirmation) {
    const status =
      labels[choice.status === "offline" ? "invisible" : choice.status];
    const time = choice.dndEndTime
      ? new Intl.DateTimeFormat(language, {
          hour: "2-digit",
          minute: "2-digit",
          hour12: false,
        }).format(choice.dndEndTime * 1000)
      : undefined;
    const label = confirmation.action(status, choice.status === "dnd");
    const checking = !other && state === "unknown";
    const observed = currentBadge(other);
    const message =
      inFlight === "write"
        ? text.pending
        : inFlight === "read"
          ? confirmation.checking
          : !live
            ? confirmation.offline
            : other
              ? undefined
              : state === "confirm"
                ? undefined
                : confirmation[state];
    return (
      <form
        className="modal-form"
        aria-busy={busy || undefined}
        onSubmit={(event) => {
          event.preventDefault();
          if (!canConnect()) return;
          apply.current?.focus({ preventScroll: true });
          if (checking) void verify(choice);
          else void send(choice);
        }}
      >
        <div className="modal-scroll workspace-presence-fields">
          <p className="presence-confirm-note">
            {observed
              ? confirmation.changed(confirmation.quote(labels[observed]))
              : confirmation.warning(
                  confirmation.quote(status) +
                    (choice.status === "dnd" ? confirmation.until(time) : ""),
                )}
          </p>
        </div>
        <footer>
          {message && (
            <p
              className="presence-confirm-message"
              role={
                live && !busy && (state === "denied" || checking)
                  ? "alert"
                  : "status"
              }
            >
              {message}
            </p>
          )}
          <div className="presence-confirm-actions">
            <button
              className="entry-secondary"
              ref={safe}
              type="button"
              onClick={closeMenu}
              disabled={busy}
            >
              {other ? text.close : confirmation.keep}
            </button>
            <button
              className="entry-primary"
              ref={apply}
              type="submit"
              aria-disabled={
                busy || !live || (!available && !checking) || undefined
              }
            >
              {checking
                ? confirmation.check
                : state === "denied" && !other
                  ? confirmation.retry(label)
                  : label}
            </button>
          </div>
        </footer>
      </form>
    );
  }
}
