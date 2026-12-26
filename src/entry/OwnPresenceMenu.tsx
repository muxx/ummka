import {
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { ResponseError } from "../../vendor/mattermost/index.js";
import { ContextPanelHeader } from "../channels/ContextPanelHeader.tsx";
import { useAccountHourCycle } from "../channels/display-preferences.ts";
import {
  SidebarActionIcon,
  SidebarActionMenu,
  SidebarMenuItem,
} from "../channels/SidebarActionMenu.tsx";
import { useMinuteClock } from "../channels/use-minute-clock.ts";
import {
  currentBadge,
  type OwnPresence,
  type OwnPresenceSource,
} from "../channels/use-own-presence.ts";
import { workspaceCopy } from "../channels/workspace-copy.ts";
import { WindowDialog } from "../controls/WindowDialog.tsx";
import { directoryProblem } from "../mattermost/account-directory-error.ts";
import type { OwnPresenceChoice } from "../mattermost/account-presence.ts";
import type { EntryLanguage } from "./language.ts";
import {
  confirmationCopy,
  confirmsChoice,
  type PresenceRow,
} from "./own-presence-confirmation.ts";
import { PresenceMark } from "./PresenceMark.tsx";

export const presenceMenuCopy = {
  en: {
    title: "Status",
    dnd: "Pause notifications",
    invisible: "Appear offline to others",
    responder: "Automatic replies are on",
    until: (time: string) => `Until ${time}`,
    tomorrow: ", tomorrow",
    indefinite: "Until you turn it off",
    times: [
      "30 minutes",
      "1 hour",
      "2 hours",
      "Until tomorrow",
      "Until I turn it off",
    ],
    back: "Back",
    close: "Close",
    pending: "Updating status…",
    failed: "Couldn’t change your status. Try again.",
    unavailable: "Presence is unavailable.",
  },
  ru: {
    title: "Статус",
    dnd: "Без уведомлений",
    invisible: "Для других — не в сети",
    responder: "Автоответ включён",
    until: (time: string) => `до ${time}`,
    tomorrow: ", завтра",
    indefinite: "Пока не выключите сами",
    times: ["30 минут", "1 час", "2 часа", "До завтра", "До отключения"],
    back: "Назад",
    close: "Закрыть",
    pending: "Меняем статус…",
    failed: "Не удалось изменить статус. Попробуйте ещё раз.",
    unavailable: "Статус присутствия недоступен.",
  },
} as const;
const durations = [30, 60, 120, -1, 0] as const;
function deadline(minutes: number, now: number) {
  if (minutes === 0) return 0;
  if (minutes !== -1) return Math.floor(now / 1000) + minutes * 60;
  const date = new Date(now);
  date.setDate(date.getDate() + 1);
  date.setHours(9, 0, 0, 0);
  return Math.floor(date.getTime() / 1000);
}
const choices = ["online", "away", "dnd", "invisible"] as const;
type Confirmation = {
  choice: OwnPresenceChoice;
  state: "confirm" | "denied" | "unknown" | "previous" | "checked";
  observed?: PresenceRow;
};

// The original Out of Office confirmation has no alternative row.
function samePresence(a?: PresenceRow, b?: PresenceRow) {
  const badge = currentBadge(a) ?? "ooo";
  return (
    badge === (currentBadge(b) ?? "ooo") &&
    (badge !== "dnd" || a?.dndEndTime === b?.dndEndTime)
  );
}

export function OwnPresenceMenu({
  anchor,
  accountName,
  compact,
  current,
  ownerId,
  connected,
  observer,
  language,
  announce,
  back,
  close,
}: {
  accountName: string;
  anchor: () => HTMLButtonElement | null;
  compact: boolean;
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
  const [inFlight, setInFlight] = useState<{
    operation: "write" | "read";
    observed?: PresenceRow;
  }>();
  const [failures, setFailures] = useState(0);
  const pending = useRef<AbortController>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  const safe = useRef<HTMLButtonElement>(null);
  const apply = useRef<HTMLButtonElement>(null);

  const hourCycle = useAccountHourCycle();
  const clock = new Intl.DateTimeFormat(language, {
    hour: hourCycle === "h23" ? "2-digit" : "numeric",
    minute: "2-digit",
    hourCycle,
  });
  const lastChoice = useRef<(typeof choices)[number]>(null);
  const userMovedFocus = useRef(false);

  const title = useId();
  const currentChoice = choices.find((status) => status === current);
  const available = Boolean(current);
  const live = connected && document.visibilityState === "visible";
  const busy = inFlight !== undefined;
  const step = plan ? "confirm" : page;
  const now = useMinuteClock(step === "duration" || current === "dnd");
  const locked = step === "confirm" && busy;
  // Commands wait for a successful poll even when the header has a cached badge.
  const latest = current || plan ? observer.get(ownerId) : undefined;
  const other = inFlight
    ? inFlight.observed
    : plan && latest?.status !== "ooo"
      ? latest
      : undefined;
  // A new observation can retire a settled result. An uncertain write
  // still needs Check unless the observer confirms the requested choice.
  if (
    plan &&
    !busy &&
    plan.state !== "confirm" &&
    plan.state !== "unknown" &&
    !samePresence(plan.observed, latest)
  )
    setPlan({ choice: plan.choice, state: "confirm" });
  const changed = Boolean(other);
  const alreadyApplied = Boolean(
    plan && other && confirmsChoice(other, plan.choice),
  );

  useLayoutEffect(
    () => () => {
      pending.current?.abort();
    },
    [],
  );
  useLayoutEffect(() => {
    if (step !== "confirm") return;
    const node = dialog.current;
    node?.showModal();
    return () => node?.close();
  }, [step]);
  useLayoutEffect(() => {
    if (step === "duration")
      dialog.current
        ?.querySelector<HTMLButtonElement>(
          `[data-sidebar-menu-option="${minutes}"]`,
        )
        ?.focus();
  }, [step, minutes]);
  useLayoutEffect(() => {
    if (step !== "list") {
      userMovedFocus.current = false;
      return;
    }
    if (userMovedFocus.current) return;
    const status = lastChoice.current ?? currentChoice ?? "online";
    const target = dialog.current?.querySelector<HTMLButtonElement>(
      `[data-sidebar-menu-option="${status}"]`,
    );
    if (!target) return;
    target.focus({ preventScroll: true });
    const rememberNavigation = () => {
      userMovedFocus.current = true;
    };
    target.addEventListener("blur", rememberNavigation);
    return () => target.removeEventListener("blur", rememberNavigation);
  }, [step, currentChoice]);
  const focusSafe =
    plan?.state === "confirm" || (changed && plan?.state !== "unknown");
  useLayoutEffect(() => {
    if (step !== "confirm") return;
    const target = focusSafe ? safe.current : apply.current;
    target?.focus({ preventScroll: true });
  }, [step, focusSafe]);
  useLayoutEffect(() => {
    if (live && (available || step === "confirm")) return;
    if (!pending.current) return;
    pending.current.abort();
    pending.current = null;
    setInFlight(undefined);
    if (inFlight?.operation === "write") {
      const observed = inFlight.observed;
      setPlan(
        (previous) => previous && { ...previous, state: "unknown", observed },
      );
    }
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
    setFailures(0);
    if (plan) {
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
  function choose(status: OwnPresenceChoice["status"], duration = minutes) {
    if (!available || !canConnect()) return;
    const choice: OwnPresenceChoice =
      status === "dnd"
        ? {
            status,
            dndEndTime: deadline(duration, Date.now()),
          }
        : { status };
    if (current === "ooo") setPlan({ choice, state: "confirm" });
    else void send(choice);
  }
  function begin(operation: "write" | "read") {
    const controller = new AbortController();
    pending.current = controller;
    setInFlight({ operation, observed: other });
    return controller;
  }
  function end(controller: AbortController) {
    if (pending.current === controller) {
      pending.current = null;
      setInFlight(undefined);
    }
  }
  function until(seconds: number) {
    const date = new Date(seconds * 1000);
    if (Number.isNaN(date.getTime())) return text.dnd;
    const time = text.until(clock.format(date));
    if (date.toDateString() === new Date(now).toDateString()) return time;
    const tomorrow = new Date(now);
    tomorrow.setDate(tomorrow.getDate() + 1);
    return (
      time +
      (date.toDateString() === tomorrow.toDateString()
        ? text.tomorrow
        : ", " + date.toLocaleDateString(language))
    );
  }
  function confirmedStatus(row?: PresenceRow) {
    const name = labels[currentBadge(row) ?? "ooo"];
    if (row?.status !== "dnd") return name;
    return (
      name + " · " + (row.dndEndTime ? until(row.dndEndTime) : text.indefinite)
    );
  }
  function complete(row: PresenceRow, outOfOffice: boolean) {
    const badge = currentBadge(row);
    if (outOfOffice && badge)
      announce(confirmation.success(confirmedStatus(row)));
    close();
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
          if (plan)
            setPlan({
              ...plan,
              state: refused ? "denied" : "unknown",
              observed: refused ? observer.get(ownerId) : other,
            });
          setFailures((count) => count + 1);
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
      else
        setPlan(
          (previous) =>
            previous && {
              ...previous,
              observed: checked,
              state: samePresence(previous.observed, checked)
                ? "previous"
                : "checked",
            },
        );
    } catch (error) {
      if (!controller.signal.aborted) {
        const issue = directoryProblem(error);
        if (issue !== "session" && issue !== "unauthorized")
          setFailures((count) => count + 1);
      }
    } finally {
      end(controller);
    }
  }

  const durationDisabled = !available || !live || busy;
  const feedback =
    step === "duration" && !live
      ? confirmation.offline
      : !available
        ? text.unavailable
        : "";
  if (!plan) {
    const list = page === "list";
    const dndDetail =
      latest?.status !== "dnd"
        ? text.dnd
        : latest.dndEndTime
          ? until(latest.dndEndTime)
          : text.times[4];
    return (
      <SidebarActionMenu
        id="workspace-presence-options"
        dialogRef={dialog}
        title={list ? text.title : labels.dnd}
        subtitle={list ? accountName : text.title}
        align="right"
        icon="presence"
        compact={compact}
        language={language}
        anchor={anchor}
        dismiss={closeMenu}
        closeLabel={text.close}
        back={goBack}
      >
        {list && current === "ooo" && (
          <div className="presence-current-note" aria-current="true">
            <PresenceMark status="ooo" />
            <span>
              {labels.ooo}
              <small>{text.responder}</small>
            </span>
            <SidebarActionIcon
              name="check"
              className="presence-current-note__check"
            />
          </div>
        )}
        {list
          ? choices.map((status) => (
              <SidebarMenuItem
                key={status}
                icon={<PresenceMark status={status} />}
                label={labels[status]}
                description={
                  status === "invisible"
                    ? text.invisible
                    : status === "dnd"
                      ? dndDetail
                      : undefined
                }
                option={status}
                busy={busy && lastChoice.current === status}
                current={current === status}
                unavailable={durationDisabled}
                onClick={() => {
                  if (!canConnect()) return;
                  lastChoice.current = status;
                  if (status === "dnd") {
                    setMinutes(60);
                    setFailures(0);
                    setPage("duration");
                  } else choose(status === "invisible" ? "offline" : status);
                }}
              />
            ))
          : durations.map((duration, index) => (
              <SidebarMenuItem
                key={duration}
                option={String(duration)}
                busy={busy && minutes === duration}
                icon="recent"
                label={text.times[index]}
                description={
                  duration ? until(deadline(duration, now)) : text.indefinite
                }
                unavailable={durationDisabled}
                onClick={() => {
                  setMinutes(duration);
                  choose("dnd", duration);
                }}
              />
            ))}
        <p className={feedback ? undefined : "form-progress"} role="status">
          {feedback || (busy ? text.pending : "")}
        </p>
        {!feedback && failures > 0 && (
          <p key={failures} role="alert">
            {text.failed}
          </p>
        )}
      </SidebarActionMenu>
    );
  }
  return (
    <WindowDialog
      presentation="alert"
      ref={dialog}
      className="workspace-presence-menu modal-layout"
      data-step="confirm"
      aria-labelledby={title}
      onBackdropDismiss={closeMenu}
      onCancel={(event) => {
        event.preventDefault();
        goBack();
      }}
    >
      <ContextPanelHeader
        id={title}
        heading={heading}
        title={other ? confirmation.changedTitle : confirmation.title}
        dialog
        back={{ label: text.back, run: goBack, disabled: locked }}
        close={{
          label: text.close,
          run: closeMenu,
          compact: true,
          disabled: locked,
        }}
      />
      {renderConfirmation(plan)}
    </WindowDialog>
  );

  function renderConfirmation({
    choice,
    state,
    observed: before,
  }: Confirmation) {
    const status =
      labels[choice.status === "offline" ? "invisible" : choice.status];
    const time = choice.dndEndTime
      ? clock.format(choice.dndEndTime * 1000)
      : undefined;
    const label = confirmation.action(status, choice.status === "dnd");
    const observed = currentBadge(other);
    const checking = state === "unknown";
    const progress =
      inFlight?.operation === "write"
        ? text.pending
        : inFlight?.operation === "read"
          ? confirmation.checking
          : state === "checked"
            ? text.title + " " + confirmation.quote(confirmedStatus(before))
            : "";
    const message = !live
      ? confirmation.offline
      : state === "checked" || state === "confirm"
        ? undefined
        : state === "previous"
          ? confirmation.previous(confirmedStatus(before))
          : other && state === "denied"
            ? text.failed
            : confirmation[state];
    return (
      <form
        className="modal-form"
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
              ? confirmation.changed(confirmation.quote(confirmedStatus(other)))
              : confirmation.warning(
                  confirmation.quote(status) +
                    (choice.status === "dnd" ? confirmation.until(time) : ""),
                )}
          </p>
        </div>
        <footer>
          <span className="form-progress" role="status">
            {progress}
          </span>
          {message && (
            <p
              key={failures}
              className="presence-confirm-message"
              role={
                live && (state === "denied" || checking) ? "alert" : "status"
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
              aria-busy={busy || undefined}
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
