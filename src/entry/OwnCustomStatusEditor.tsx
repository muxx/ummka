import {
  type MouseEvent,
  type PointerEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { isMobile } from "../build-platform.ts";
import { ComposerEmojiPicker } from "../channels/ComposerEmojiPicker.tsx";
import {
  StatusEmoji,
  statusEmojiName,
  statusExpiryLabel,
} from "../channels/CustomUserStatus.tsx";
import {
  useAccountHourCycle,
  useAccountTimeZone,
} from "../channels/display-preferences.ts";
import { useDelayedVisibility } from "../channels/use-delayed-visibility.ts";
import { useMinuteClock } from "../channels/use-minute-clock.ts";
import { firesTouchEvents } from "../controls/button-activation.ts";
import { useDialogViewport, WindowDialog } from "../controls/WindowDialog.tsx";
import { WindowSelect } from "../controls/WindowSelect.tsx";
import type { CustomUserStatus } from "../mattermost/custom-user-status.ts";
import type { StatusDuration } from "../mattermost/own-custom-status.ts";
import { statusDurations } from "../mattermost/own-custom-status.ts";
import { deviceTimezone } from "../mattermost/profile-timezone.ts";
import type { StatusSuggestion } from "../mattermost/recent-custom-statuses.ts";
import type { TeamWorkspace } from "./AccountTeamWindow.tsx";
import {
  customStatusDateInput,
  customStatusExpiry,
  nextCustomStatusDate,
} from "./custom-status-expiry.ts";
import type { EntryLanguage } from "./language.ts";
import { OwnProfileHeading } from "./OwnProfileHeading.tsx";
import { ownStatusCopy } from "./own-status-copy.ts";
import {
  type ExpiryParts,
  expiryParts,
  StatusExpiryFields,
} from "./StatusExpiryFields.tsx";
import { useOwnCustomStatusEditor } from "./use-own-custom-status-editor.ts";
import "./own-custom-status.css";

const presets = [
  ["calendar", "one_hour"],
  ["hamburger", "thirty_minutes"],
  ["sneezing_face", "today"],
  ["house", "today"],
  ["palm_tree", "this_week"],
] as const;
type Draft = {
  emoji: string;
  text: string;
  when: StatusDuration | "keep";
  exact: ExpiryParts;
  exactAt?: number;
  keptUntil?: number;
};

export function StatusFace() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M8.2 14a4.2 4.2 0 0 0 7.6 0M9 9h.01M15 9h.01" />
    </svg>
  );
}
export function OwnCustomStatusEditor({
  workspace,
  language,
  profileTimeZone,
  cached,
  back,
  close,
  completed,
  announce,
}: {
  workspace: TeamWorkspace;
  language: EntryLanguage;
  profileTimeZone?: string;
  cached?: CustomUserStatus | null;
  back: () => void;
  close: () => void;
  completed: (cleared: boolean, detached: boolean) => void;
  announce: (message: string) => void;
}) {
  const c = ownStatusCopy[language],
    id = useId();
  const accountTimeZone = useAccountTimeZone();
  const [timeZone] = useState(
    () => accountTimeZone ?? profileTimeZone ?? deviceTimezone(),
  );
  const model = useOwnCustomStatusEditor(workspace, completed, (issue) =>
    announce(c.errors[issue]),
  );
  const observed = model.current === undefined ? cached : model.current?.status;
  const [edits, setEdits] = useState<Partial<Draft>>();
  // Relative choices stop moving once the request has a concrete deadline.
  const sent = model.attempt?.value?.expiresAt;
  const presetDeadline =
    sent && edits?.when !== "keep" && edits?.when !== "date_and_time"
      ? Date.parse(sent)
      : undefined;
  const deadlines = [
    presetDeadline,
    edits?.keptUntil,
    edits?.exactAt,
    observed?.expiresAt,
  ].filter((at): at is number => typeof at === "number" && at > Date.now());
  const now = useMinuteClock(
    true,
    deadlines.length ? Math.min(...deadlines) : null,
  );
  const original =
    observed && (observed.expiresAt === null || observed.expiresAt > now)
      ? observed
      : undefined;
  const [openedEmpty] = useState(!original);
  const values: Draft = {
    emoji: observed?.emoji ?? "",
    text: observed?.text ?? "",
    when: observed?.expiresAt ? "keep" : observed ? "" : "today",
    keptUntil: observed?.expiresAt ?? undefined,
    exact:
      model.current?.duration === "date_and_time" && original?.expiresAt
        ? expiryParts(customStatusDateInput(original.expiresAt, timeZone))
        : expiryParts(),
    exactAt:
      model.current?.duration === "date_and_time"
        ? (original?.expiresAt ?? undefined)
        : undefined,
    ...edits,
  };
  const expired =
    values.when === "keep" &&
    values.keptUntil !== undefined &&
    values.keptUntil <= now;
  const draft: Draft = expired
    ? { ...values, when: "today" }
    : values.when === "keep" &&
        values.keptUntil &&
        values.keptUntil !== original?.expiresAt
      ? {
          ...values,
          when: "date_and_time",
          exact: expiryParts(customStatusDateInput(values.keptUntil, timeZone)),
          exactAt: values.keptUntil,
        }
      : values;
  const [clipped, setClipped] = useState(false);
  const [picker, setPicker] = useState<{
    button: HTMLButtonElement;
    keyboard: boolean;
  }>();
  const dialog = useRef<HTMLDialogElement>(null),
    input = useRef<HTMLInputElement>(null);
  useDialogViewport(dialog);
  useLayoutEffect(() => {
    const node = dialog.current;
    node?.showModal();
    if (
      isMobile &&
      !document.documentElement.hasAttribute("data-keyboard-navigation")
    )
      node
        ?.querySelector<HTMLElement>(".modal-scroll")
        ?.focus({ preventScroll: true });
    else input.current?.focus({ preventScroll: true });
    return () => node?.close();
  }, []);
  const fields = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const area = fields.current;
    if (!area || openedEmpty || isMobile) return;
    // Freeze the compact desktop layout before a profile error or a remote
    // clear can resize it. The mobile form already fills the viewport.
    if (model.waiting && !area.style.height)
      area.style.height = getComputedStyle(area).height;
    if (!model.waiting && !model.busy) area.style.height = "";
  }, [model.waiting, model.busy, openedEmpty]);
  const paletteHost = useRef<HTMLDivElement>(null);
  const emojiButton = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!model.busy && model.issue === "emoji") emojiButton.current?.focus();
  }, [model.busy, model.issue]);
  function dismissOutsidePalette(target: EventTarget | null) {
    if (
      picker &&
      target instanceof Node &&
      !paletteHost.current?.contains(target) &&
      !emojiButton.current?.contains(target)
    )
      setPicker(undefined);
  }
  const primary = useRef<HTMLButtonElement>(null);
  const [submitLayout, setSubmitLayout] = useState({
    clear: false,
    reserveClear: false,
    choices: false,
    choicesPending: false,
    saveDisabled: false,
    invalidDate: false,
    expired: false,
  });
  const clearAction = useRef<HTMLButtonElement>(null);
  // A refusal may enable the action between pressing and releasing it.
  const blockedMouse = useRef<Element | null>(null);
  const blockedTouch = useRef<Element | null>(null);
  const touchEnded = useRef(false);
  function unavailable(target: EventTarget) {
    return target instanceof Element
      ? target.closest("button[aria-disabled=true]")
      : null;
  }
  function guardPress(event: MouseEvent | PointerEvent) {
    const touch =
      "pointerType" in event
        ? event.pointerType === "touch"
        : firesTouchEvents(event.nativeEvent);
    // A real mouse press starts a new gesture. Compatibility events
    // generated for a touch have no intervening mouse pointerdown.
    if (event.type === "pointerdown" && !touch && touchEnded.current)
      blockedTouch.current = null;
    const blocked = touch ? blockedTouch : blockedMouse;
    // Compatibility mouse events arrive after touchend, possibly after the refusal.
    if (!touch || event.type === "pointerdown")
      blocked.current = unavailable(event.target);
    if (blocked.current) event.preventDefault();
  }
  const submittedFocus = useRef<{
    button: HTMLButtonElement;
    clear: boolean;
  } | null>(null);
  const suggestionFocus = useRef<"save" | "text" | null>(null);
  function rememberAction(button: HTMLButtonElement | null, clear: boolean) {
    setSubmitLayout({
      clear: Boolean(clearAction.current),
      reserveClear,
      choices: reserveChoices,
      choicesPending: model.choicesPending,
      saveDisabled: Boolean(primary.current?.disabled),
      invalidDate,
      expired,
    });
    submittedFocus.current =
      button && document.activeElement === button ? { button, clear } : null;
  }
  useLayoutEffect(() => {
    if (model.busy || !model.issue) return;
    const origin = submittedFocus.current;
    if (
      !origin ||
      !["uncertain", "refused", "changed", "unchanged"].includes(model.issue)
    )
      return;
    const active = document.activeElement;
    if (
      active &&
      active !== origin.button &&
      active !== document.body &&
      active !== dialog.current
    ) {
      submittedFocus.current = null;
      return;
    }
    const target =
      model.issue !== "uncertain" && origin.clear && clearAction.current
        ? clearAction.current
        : primary.current;
    if (!workspace.online || !target || target.disabled) return;
    submittedFocus.current = null;
    target.focus({ preventScroll: true });
  }, [model.busy, model.issue, workspace.online]);
  useLayoutEffect(() => {
    const target = suggestionFocus.current;
    suggestionFocus.current = null;
    if (target === "save") {
      const button = primary.current;
      if (button && !button.disabled) button.focus({ preventScroll: true });
      else
        dialog.current
          ?.querySelector<HTMLElement>(".modal-scroll")
          ?.focus({ preventScroll: true });
    } else if (target === "text") {
      const field = input.current;
      field?.focus({ preventScroll: true });
      field?.setSelectionRange(field.value.length, field.value.length);
    }
  });
  const reserveClear = model.busy
    ? submitLayout.reserveClear
    : !original && (model.waiting || model.current === undefined);
  const checking =
    Boolean(model.attempt) && (model.phase === "checking" || !model.busy);
  const locked = model.busy || Boolean(model.attempt);
  const canType = !locked && model.issue !== "disabled";
  const editable =
    canType && (model.current !== undefined || !workspace.online);
  const set = (change: Partial<Draft>) => {
    if (!editable) return;
    if (model.issue !== "load") model.edit();
    setEdits({ ...(model.current === undefined ? edits : draft), ...change });
  };
  const text = draft.text.trim(),
    emoji = draft.emoji || (text ? "speech_balloon" : "");
  const count = Array.from(draft.text).length,
    has = Boolean(emoji || text);

  const reserveChoices = model.busy
    ? submitLayout.choices
    : model.waiting
      ? openedEmpty
      : !has;
  const choicesPending = model.busy
    ? submitLayout.choicesPending
    : model.choicesPending;
  const showWaiting = useDelayedVisibility(
    model.reading && !has && model.issue !== "disabled",
  );
  const focusedChoice = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const previous = focusedChoice.current;
    if (
      previous &&
      (!previous.isConnected || previous.matches(":disabled")) &&
      (document.activeElement === document.body ||
        document.activeElement === previous)
    )
      revealInput();
  });
  function revealInput() {
    input.current?.focus({ preventScroll: true });
    input.current?.scrollIntoView({ block: "nearest" });
  }
  function retry(read: () => void) {
    revealInput();
    read();
  }
  const end =
    draft.when === "keep"
      ? (original?.expiresAt ?? undefined)
      : draft.when === "date_and_time"
        ? draft.exactAt
        : (presetDeadline ??
          customStatusExpiry(draft.when, now, timeZone, language, ""));
  const dirty =
    has &&
    (original?.emoji !== emoji ||
      original?.text !== text ||
      (draft.when !== "keep" &&
        (draft.when !== "" || original?.expiresAt !== null)));
  const invalidDate =
    draft.when === "date_and_time" && (end === undefined || end <= now);
  const expiredDuringSubmit =
    (presetDeadline !== undefined && presetDeadline <= now) ||
    (model.busy &&
      ((expired && !submitLayout.expired) ||
        (invalidDate && !submitLayout.invalidDate)));
  const valid =
    editable &&
    workspace.online &&
    model.current !== undefined &&
    dirty &&
    count <= 100 &&
    (draft.when === "" || (end !== undefined && end > now));
  const options: { value: Draft["when"]; label: string }[] =
    statusDurations.map((value) => ({ value, label: c.durations[value] }));
  if (original?.expiresAt) options.unshift({ value: "keep", label: c.keep });
  const hourCycle = useAccountHourCycle();
  const endLabel =
    end === undefined
      ? undefined
      : statusExpiryLabel(end, now, language, timeZone, hourCycle);
  const serverStatus = model.issue === "changed" ? model.current?.status : null;
  const serverExpiry = serverStatus?.expiresAt
    ? statusExpiryLabel(
        serverStatus.expiresAt,
        now,
        language,
        timeZone,
        hourCycle,
      )
    : c.brief[""];
  function save() {
    if (model.busy) return;
    rememberAction(primary.current, model.attempt?.value === null);
    if (model.attempt) {
      void model.submit(model.attempt.value, true);
      return;
    }
    if (!valid) return;
    setPicker(undefined);
    const at = Date.now();
    const deadline =
      draft.when === "keep"
        ? (original?.expiresAt ?? undefined)
        : draft.when === "date_and_time"
          ? end
          : customStatusExpiry(draft.when, at, timeZone, language, "");
    if (draft.when !== "" && (deadline === undefined || deadline <= at)) return;
    const duration =
      draft.when === "keep"
        ? model.current?.duration || "date_and_time"
        : draft.when;
    setEdits(draft);
    void model.submit({
      emoji,
      text,
      duration,
      ...(deadline !== undefined && {
        expiresAt: new Date(deadline).toISOString(),
      }),
    });
  }
  function chosenDate(exact: ExpiryParts, at = Date.now()) {
    return {
      exact,
      exactAt: customStatusExpiry(
        "date_and_time",
        at,
        timeZone,
        language,
        `${exact.date}T${exact.hour}:${exact.minute}`,
      ),
    };
  }
  function futureExact(previous?: Draft) {
    const at = Date.now();
    // A local time can identify two instants when the clock moves back.
    if (previous?.exactAt !== undefined && previous.exactAt > at)
      return { exact: previous.exact, exactAt: previous.exactAt };
    return chosenDate(expiryParts(nextCustomStatusDate(at, timeZone)), at);
  }
  const choose = (row: StatusSuggestion, keyboard: boolean) => {
    suggestionFocus.current = isMobile && !keyboard ? "save" : "text";
    set({
      emoji: row.emoji,
      text: row.text,
      when: row.duration,
      keptUntil: undefined,
      exact: expiryParts(),
      exactAt: undefined,
      ...(row.duration === "date_and_time" && futureExact()),
    });
  };
  function group(title: string, rows: StatusSuggestion[]) {
    return (
      rows.length > 0 && (
        <section aria-label={title} className="own-status-group">
          <h3>{title}</h3>
          {rows.map((row) => (
            <button
              type="button"
              className="own-status-choice"
              key={row.text + row.emoji}
              aria-label={
                row.text
                  ? undefined
                  : [
                      c.emojiOnly,
                      statusEmojiName(row.emoji),
                      c.brief[row.duration],
                    ].join(", ")
              }
              disabled={!editable}
              onClick={(event) =>
                choose(
                  row,
                  event.detail === 0 ||
                    document.documentElement.hasAttribute(
                      "data-keyboard-navigation",
                    ),
                )
              }
            >
              <span aria-hidden="true">
                <StatusEmoji name={row.emoji} />
              </span>
              <span>{row.text || c.emojiOnly}</span>
              <small>{c.brief[row.duration]}</small>
            </button>
          ))}
        </section>
      )
    );
  }
  return (
    <WindowDialog
      ref={dialog}
      presentation="screen"
      className="window-form window-form--editor own-profile-dialog own-status-editor modal-layout"
      aria-labelledby={id}
      onClickCapture={(event) => {
        if (event.target !== event.currentTarget)
          dismissOutsidePalette(event.target);
      }}
      onFocusCapture={(event) => {
        focusedChoice.current = event.target.closest(
          ".own-status-choice, .own-status-fields > p > button",
        );
        if (document.documentElement.hasAttribute("data-keyboard-navigation"))
          dismissOutsidePalette(event.target);
      }}
      onCancel={(event) => {
        event.preventDefault();
        back();
      }}
    >
      <OwnProfileHeading
        title={c.title}
        detail={
          <small
            className="own-status-connectivity"
            role="status"
            data-reserve={c.offlinePending}
          >
            {model.busy && !workspace.online ? c.offlinePending : ""}
          </small>
        }
        id={id}
        back={back}
        dismiss={close}
        backLabel={c.back}
        closeLabel={c.close}
      />
      <form
        className="modal-form"
        data-writing={model.busy || undefined}
        onPointerDown={guardPress}
        onTouchStart={(event) => {
          touchEnded.current = false;
          if (event.touches.length === 1)
            blockedTouch.current = unavailable(event.target);
        }}
        onTouchCancel={() => {
          blockedTouch.current = null;
        }}
        onTouchEnd={(event) => {
          touchEnded.current = !event.touches?.length;
          if (blockedTouch.current && event.cancelable) {
            event.preventDefault();
            // Canceling the last touch suppresses its compatibility click.
            // A mouse-only press may arrive next with no pointer metadata.
            if (touchEnded.current && event.nativeEvent.defaultPrevented)
              blockedTouch.current = null;
          }
        }}
        onMouseDown={guardPress}
        onClickCapture={(event) => {
          if (!event.detail || !(event.target instanceof Node)) return;
          const source = firesTouchEvents(event.nativeEvent);
          const touch = source ?? blockedTouch.current?.contains(event.target);
          const blocked = touch ? blockedTouch : blockedMouse;
          if (blocked.current?.contains(event.target)) {
            event.preventDefault();
            event.stopPropagation();
          }
          blocked.current = null;
        }}
        onKeyDown={(event) => {
          if (
            (event.repeat ||
              (event.target instanceof HTMLButtonElement &&
                event.target.getAttribute("aria-disabled") === "true")) &&
            (event.key === "Enter" ||
              (event.key === " " && event.target instanceof HTMLButtonElement))
          )
            event.preventDefault();
        }}
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        <div
          tabIndex={-1}
          ref={fields}
          data-reserve-choices={reserveChoices ? "" : undefined}
          className="modal-scroll window-form-fields own-profile-fields own-status-fields"
        >
          <label htmlFor={id + "-status"}>{c.field}</label>
          <div className="own-status-input">
            <button
              type="button"
              ref={emojiButton}
              aria-invalid={model.issue === "emoji" || undefined}
              aria-describedby={
                model.issue === "emoji" ? id + "-emoji-error" : undefined
              }
              aria-label={
                draft.emoji
                  ? c.selectedEmoji(statusEmojiName(draft.emoji))
                  : text
                    ? c.defaultEmoji
                    : c.emoji
              }
              aria-controls={id + "-palette"}
              aria-expanded={Boolean(picker && editable)}
              disabled={!editable}
              onClick={(event) =>
                setPicker(
                  picker
                    ? undefined
                    : {
                        button: event.currentTarget,
                        keyboard: event.detail === 0,
                      },
                )
              }
            >
              {emoji ? <StatusEmoji name={emoji} /> : <StatusFace />}
            </button>
            <input
              ref={input}
              id={id + "-status"}
              value={draft.text}
              readOnly={!canType}
              aria-busy={
                (workspace.online &&
                  model.current === undefined &&
                  (!model.issue || model.retryingProfile)) ||
                undefined
              }
              placeholder={c.placeholder}
              autoComplete="off"
              onChange={(event) => {
                const characters = Array.from(event.target.value);
                setClipped(characters.length > 100);
                const text = characters.slice(0, 100).join("");
                if (model.current === undefined && canType)
                  setEdits({ ...edits, text });
                else set({ text });
              }}
              aria-invalid={count > 100 || undefined}
              aria-describedby={count >= 80 ? id + "-count" : undefined}
            />
            {has && (
              <button
                type="button"
                aria-label={c.reset}
                disabled={!editable}
                onClick={() => {
                  set({
                    emoji: "",
                    text: "",
                    when: "today",
                    exact: expiryParts(),
                    exactAt: undefined,
                    keptUntil: undefined,
                  });
                  input.current?.focus();
                }}
              >
                ×
              </button>
            )}
          </div>
          {model.issue === "emoji" && (
            <small
              className="window-form-error"
              role="alert"
              id={id + "-emoji-error"}
            >
              {c.errors.emoji}
            </small>
          )}
          {count >= 80 && (
            <small id={id + "-count"}>
              <span aria-live="polite">
                {clipped ? c.limit : `${count} ${c.count}`}
              </span>
            </small>
          )}
          {model.issue === "load" && (
            <p role="alert" className="window-form-error">
              {c.errors.load}{" "}
              <button
                type="button"
                aria-label={
                  model.recentFailed ? c.retry + " · " + c.field : undefined
                }
                disabled={model.retryingProfile || !workspace.online}
                onClick={() => retry(model.retryProfile)}
              >
                {c.retry}
              </button>
            </p>
          )}
          {!has && model.recentFailed && (
            <p role="status">
              {c.recentFailed}{" "}
              <button
                type="button"
                aria-label={
                  model.issue === "load"
                    ? c.retry + " · " + c.recent
                    : undefined
                }
                disabled={!workspace.online}
                onClick={() => retry(model.retryRecent)}
              >
                {c.retry}
              </button>
            </p>
          )}
          <span className="form-progress" role="status">
            {showWaiting ? c.loading : ""}
          </span>
          {has ? (
            <>
              <WindowSelect<Draft["when"]>
                label={c.when}
                value={draft.when}
                options={options}
                disabled={!editable}
                onChange={(when) =>
                  set({
                    when,
                    keptUntil:
                      when === "keep"
                        ? (original?.expiresAt ?? undefined)
                        : undefined,
                    ...(when === "date_and_time" && futureExact(draft)),
                  })
                }
              />
              {draft.when === "date_and_time" && (
                <StatusExpiryFields
                  language={language}
                  hourCycle={hourCycle}
                  id={id}
                  today={customStatusDateInput(now, timeZone).slice(0, 10)}
                  exact={draft.exact}
                  disabled={!editable}
                  invalid={invalidDate && !expiredDuringSubmit}
                  onChange={(value) => set(chosenDate(value))}
                />
              )}
              {expiredDuringSubmit ? (
                <small role="status">{c.expiredPending}</small>
              ) : endLabel && !invalidDate ? (
                <small>
                  {c.until}{" "}
                  {endLabel.charAt(0).toLocaleLowerCase(language) +
                    endLabel.slice(1)}
                </small>
              ) : (
                draft.when === "" && <small>{c.noDeadline}</small>
              )}
            </>
          ) : choicesPending ? null : (
            <>
              {group(c.recent, model.recent)}
              {group(
                c.suggested,
                presets
                  .map(([face, duration], i) => ({
                    emoji: face,
                    duration,
                    text: c.presets[i],
                  }))
                  .filter(
                    (row) => !model.recent.some((r) => r.text === row.text),
                  ),
              )}
            </>
          )}
        </div>
        <footer className="own-profile-footer">
          <span role="status" className="form-progress">
            {model.phase === "checking"
              ? c.checking
              : model.phase === "clearing"
                ? c.clearing
                : model.phase === "saving"
                  ? c.saving
                  : ""}
          </span>
          <p role="status" className="window-form-status">
            {!workspace.online && !model.busy
              ? c.offline
              : expired && (!model.busy || submitLayout.expired)
                ? c.expired
                : ""}
          </p>
          {model.issue && model.issue !== "emoji" && model.issue !== "load" && (
            <p role="alert" className="window-form-error">
              {c.errors[model.issue]}{" "}
              {model.issue === "changed" &&
                (serverStatus
                  ? [
                      serverStatus.emoji && `:${serverStatus.emoji}:`,
                      serverStatus.text,
                      serverExpiry,
                    ]
                      .filter(Boolean)
                      .join(" · ")
                  : c.noStatus)}{" "}
            </p>
          )}
          <div className="own-profile-actions">
            {(model.busy
              ? submitLayout.clear
              : (original || reserveClear) && !checking) && (
              <button
                type="button"
                ref={clearAction}
                className="form-action own-status-clear"
                style={reserveClear ? { visibility: "hidden" } : undefined}
                aria-busy={model.phase === "clearing" || undefined}
                aria-disabled={model.busy || undefined}
                disabled={
                  !model.busy &&
                  (reserveClear || !editable || !workspace.online)
                }
                onClick={() => {
                  if (model.busy) return;
                  setPicker(undefined);
                  rememberAction(clearAction.current, true);
                  setEdits(draft);
                  void model.submit(null);
                }}
              >
                {c.clear}
              </button>
            )}
            <div className="own-status-decisions">
              <button type="button" className="form-action" onClick={back}>
                {c.cancel}
              </button>
              <button
                type="submit"
                ref={primary}
                tabIndex={
                  model.busy && submitLayout.saveDisabled ? -1 : undefined
                }
                className="form-action"
                data-tone="primary"
                aria-busy={
                  (model.busy && model.phase !== "clearing") || undefined
                }
                aria-disabled={model.busy || undefined}
                disabled={
                  !model.busy && (checking ? !workspace.online : !valid)
                }
              >
                {checking ? c.check : c.save}
              </button>
            </div>
          </div>
        </footer>
      </form>
      <div
        className="own-status-palette-host"
        id={id + "-palette"}
        ref={paletteHost}
      >
        {picker && editable && (
          <ComposerEmojiPicker
            anchored
            title={c.emoji}
            account={workspace.connection}
            anchor={picker.button}
            keyboard={picker.keyboard}
            language={language}
            online={workspace.online}
            close={(choice) => {
              setPicker(undefined);
              if (choice) set({ emoji: choice.reference.name });
              picker.button.focus({ preventScroll: true });
              picker.button.scrollIntoView({
                block: "nearest",
                inline: "nearest",
              });
              return Boolean(choice);
            }}
          />
        )}
      </div>
    </WindowDialog>
  );
}
