import {
  type FocusEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { observeAnchoredMenu } from "../controls/anchored-menu.ts";
import {
  guardButtonActivation,
  pressStart,
  startedDisabled,
} from "../controls/button-activation.ts";
import {
  DialogCloseButton,
  prefersActionSheet,
  useModalDialog,
  WindowDialog,
} from "../controls/WindowDialog.tsx";
import type { EntryLanguage } from "../entry/language.ts";
import { PaneActionIcon } from "./PaneActionIcon.tsx";
import type { TimelineViewport } from "./timeline-viewport.ts";
import { useListHeaderFit } from "./use-list-header-fit.ts";
import { workspaceCopy } from "./workspace-copy.ts";
import "./channel-refresh-status.css";

export type HistoryRefreshFailure = {
  viewport: TimelineViewport;
  busy?: AbortSignal;
  storage: boolean;
  retry: () => void;
};

const refreshCopy = {
  en: {
    short: "Not updated",
    failed: "Messages not updated",
    reason: "Couldn’t check for new messages",
    detail:
      "Showing messages saved on this device. New messages and edits may be missing.",
    busy: "Checking…",
    updated: "Messages updated",
    close: "Close",
  },
  ru: {
    short: "Не обновлено",
    failed: "Сообщения не обновлены",
    reason: "Не удалось проверить новые сообщения",
    detail:
      "Показана переписка с устройства. Здесь может не быть новых сообщений и правок.",
    busy: "Проверяем…",
    updated: "Сообщения обновлены",
    close: "Закрыть",
  },
};

export function useHistoryRefreshStatus(
  failure: HistoryRefreshFailure | undefined,
  refreshedViewport: TimelineViewport | undefined,
  language: EntryLanguage,
  visible: boolean,
) {
  const text = refreshCopy[language];

  const previous = useRef<HistoryRefreshFailure | undefined>(undefined);
  const [updated, setUpdated] = useState<TimelineViewport>();
  useLayoutEffect(() => {
    const last = previous.current;
    // A compact thread can hide the channel while the check finishes.
    // Consume a pending result only on return to the same reader.
    if (visible || failure) previous.current = failure;
    if (!visible || failure || !refreshedViewport) setUpdated(undefined);
    else if (
      last?.busy &&
      !last.busy.aborted &&
      last.viewport === refreshedViewport
    )
      setUpdated(refreshedViewport);
  }, [failure, refreshedViewport, visible]);
  const status = useRefreshStatus(
    failure && { ...failure, busy: !!failure.busy },
    language,
    visible,
    {
      reason: failure?.storage ? workspaceCopy[language].storage : text.reason,
      detail: text.detail,
    },
    "history",
  );
  return failure
    ? status
    : {
        ...status,
        announcement:
          visible && updated && updated === refreshedViewport && text.updated,
      };
}

type RefreshAction = Omit<HistoryRefreshFailure, "busy" | "retry"> & {
  busy: boolean;
  blocked?: boolean;
  retry: (keyboard: boolean) => void;
  restoreFocus?: () => void;
  scope?: string;
};
type RefreshCopy = {
  reason: string;
  detail: string;
  reserveDetail?: string;
  retryLabel?: string;
  success?: string;
  context?: string;
};

// Announce each change on the active surface only, even after reopening.
function useDelivery(value: string | undefined, inDialog: boolean) {
  const [delivery, setDelivery] = useState<{
    value?: string;
    target?: "dialog" | "header";
  }>({});
  useLayoutEffect(() => {
    if (delivery.value !== value)
      setDelivery({
        value,
        target: inDialog ? "dialog" : "header",
      });
    else if (
      delivery.target &&
      delivery.target !== (inDialog ? "dialog" : "header")
    )
      setDelivery({ value: delivery.value });
  }, [delivery, inDialog, value]);
  return delivery;
}

export function RefreshContext({
  value,
  announce,
}: {
  value: string;
  announce: boolean;
}) {
  return (
    <>
      <span className="list-announcement" role="status">
        {announce ? value : ""}
      </span>
      {!announce && value && <span className="list-announcement">{value}</span>}
    </>
  );
}

export function useRefreshStatus(
  failure: RefreshAction | undefined,
  language: EntryLanguage,
  visible: boolean,
  message: RefreshCopy,
  layout: "history" | "collection",
) {
  const text = { ...refreshCopy[language], ...message };
  const description = useId();
  const [measured, setFit] = useState<"full" | "compact" | "below">("full");
  // Collection titles already truncate. A second row would push the list down.
  const fit =
    measured === "below" && layout === "collection" ? "compact" : measured;
  const indicator = useListHeaderFit<HTMLDivElement>(
    !!failure && visible,
    language,
    setFit,
  );
  // An open explanation must never take over a different list’s retry.
  const [popup, setPopup] = useState<{
    owner: HTMLButtonElement;
    scope?: string;
  }>();
  const details = popup?.scope === failure?.scope ? popup?.owner : undefined;
  const retry = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const focused = useRef<(() => void) | null>(null);
  const below = fit === "below";
  const compact = fit === "compact";
  const busy = !!failure?.busy;
  const blocked = busy || failure?.blocked;
  const inset = below && visible ? failure?.viewport : undefined;
  const bar = useRef<HTMLDivElement>(null);
  const previousInset = useRef<TimelineViewport | undefined>(undefined);
  // biome-ignore lint/correctness/useExhaustiveDependencies: The retry caption can change the height of the bar.
  useLayoutEffect(() => {
    // The title can move the action onto its own row in a nested layout
    // commit. Fit before the next animation frame samples the new origin.
    (inset ?? previousInset.current)?.fitBeforePaint?.(bar.current);
    previousInset.current = inset;
  }, [inset, busy]);

  const reason = text.reason;
  // The dialog has its own live heading. Closing it is not a new result.
  const result = failure && visible ? (busy ? text.busy : reason) : undefined;
  const [reported, setReported] = useState<string>();
  useLayoutEffect(() => {
    if (reported !== result) setReported(undefined);
  }, [reported, result]);
  useLayoutEffect(() => {
    if (popup && (!failure || !visible || below || !details))
      setPopup(undefined);
    if (details && below && visible && failure) {
      retry.current?.focus({ preventScroll: true });
      return;
    }
    if (!focused.current) return;
    const active = document.activeElement;
    const disappearing =
      (compact && active === retry.current) ||
      ((below || (busy && !compact)) && active === opener.current);
    if ((active === document.body || disappearing) && visible) {
      if (failure)
        (compact ? opener : retry).current?.focus({ preventScroll: true });
      else focused.current();
    }
    if (!failure || !visible) focused.current = null;
  }, [failure, visible, below, compact, details, popup, busy]);

  const inDialog = !!(failure && details && visible && !below);
  const delivery = useDelivery(message.success, inDialog);
  const context = useDelivery(message.context, inDialog);
  const success = delivery.target === "header" ? delivery.value : undefined;
  const headerContext = !inDialog && context.target === "header";
  if (!failure)
    return { announcement: undefined, success, inDialog, headerContext };
  function remember() {
    if (failure)
      focused.current = () => {
        failure.restoreFocus?.();
        if (document.activeElement === document.body)
          failure.viewport.current?.focus({ preventScroll: true });
      };
  }
  function forget(event: FocusEvent) {
    if (event.relatedTarget) focused.current = null;
  }
  const action = (measureOnly = false) => (
    <button
      type="button"
      key={failure.scope === undefined ? "retry" : `retry:${failure.scope}`}
      ref={measureOnly ? undefined : retry}
      disabled={measureOnly}
      aria-label={busy ? undefined : text.retryLabel}
      aria-hidden={measureOnly || compact || undefined}
      className="channel-refresh-retry"
      onFocus={remember}
      onBlur={forget}
      aria-disabled={blocked || undefined}
      {...pressStart}
      aria-busy={busy || undefined}
      onKeyDown={(e) => guardButtonActivation(e, blocked)}
      onClick={
        blocked
          ? undefined
          : (event) => {
              if (startedDisabled(event)) return;
              event.currentTarget.focus({ preventScroll: true });
              failure.retry(event.detail === 0);
            }
      }
    >
      {busy ? text.busy : workspaceCopy[language].retry}
    </button>
  );
  return {
    success,
    inDialog,
    headerContext,
    announcement: !details && reported !== result && result,
    indicator: (
      <>
        {/* Dismissing details silences the live region, but the opener still needs its reason. */}
        {!compact && !busy && !below && (
          <span hidden id={description}>
            {layout === "history" ? reason : `${reason}. ${text.detail}`}
          </span>
        )}
        <div
          ref={indicator}
          className="channel-refresh"
          data-fit={fit}
          data-busy={busy || undefined}
        >
          <button
            type="button"
            className="channel-refresh-info"
            key={failure.scope === undefined ? "info" : `info:${failure.scope}`}
            ref={opener}
            aria-hidden={below || (busy && !compact) || undefined}
            aria-label={busy ? text.busy : compact ? reason : undefined}
            aria-describedby={compact || busy ? undefined : description}
            aria-haspopup="dialog"
            onFocus={remember}
            onBlur={forget}
            aria-disabled={busy || undefined}
            onKeyDown={(e) => guardButtonActivation(e, busy)}
            onClick={
              busy
                ? undefined
                : (event) => {
                    // WebKit can leave the prior heading focused after a pointer
                    // click. Give the modal a return target owned by this status.
                    event.currentTarget.focus({ preventScroll: true });
                    setPopup({
                      owner: event.currentTarget,
                      scope: failure.scope,
                    });
                  }
            }
          >
            <PaneActionIcon name="warning" />
            <span>{text.short}</span>
          </button>
          {/* Measure the complete toolbar even while the live action is below. */}
          {layout === "collection" ? (
            <span
              className="channel-refresh-slot"
              data-reserve={busy ? workspaceCopy[language].retry : text.busy}
            >
              {action(below)}
            </span>
          ) : (
            action(below)
          )}
        </div>
        {details && !below && visible && (
          <RefreshDetails
            owner={details}
            announceContext={context.target === "dialog"}
            onFocus={remember}
            language={language}
            text={{
              ...text,
              success:
                delivery.target === "dialog"
                  ? delivery.value
                  : message.success !== undefined
                    ? ""
                    : undefined,
            }}
            failure={failure}
            dismiss={() => {
              setReported(result);
              setPopup(undefined);
              (busy && !compact ? retry : opener).current?.focus({
                preventScroll: true,
              });
            }}
          />
        )}
      </>
    ),
    bar: below && (
      <div
        ref={bar}
        className="channel-refresh-bar"
        data-reading-inset=""
        data-busy={busy || undefined}
      >
        {!busy && (
          <>
            <PaneActionIcon name="warning" />
            <span>{failure.storage ? reason : text.failed}</span>
          </>
        )}
        {action()}
      </div>
    ),
  };
}

function RefreshDetails({
  announceContext,
  owner,
  onFocus,
  language,
  text,
  failure,
  dismiss,
}: {
  announceContext: boolean;
  owner: HTMLButtonElement;
  onFocus: () => void;
  language: EntryLanguage;
  text: typeof refreshCopy.en & RefreshCopy;
  failure: RefreshAction;
  dismiss: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const retry = useRef<HTMLButtonElement>(null);
  function close() {
    // A native modal keeps the header inert until it closes.
    dialog.current?.close();
    dismiss();
  }
  const blocked = failure.busy || failure.blocked;
  const title = useId();
  useModalDialog(dialog, retry, { preventScroll: true });
  useLayoutEffect(() => {
    if (dialog.current)
      return observeAnchoredMenu(
        dialog.current,
        () => ({ element: owner, align: "right" }),
        { actionSheet: prefersActionSheet },
      );
  }, [owner]);
  return createPortal(
    <WindowDialog
      ref={dialog}
      onFocus={onFocus}
      presentation="actions"
      className="modal-layout channel-refresh-details"
      aria-labelledby={title}
      onBackdropDismiss={close}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <div className="modal-scroll">
        <header>
          <h2
            id={title}
            aria-live="polite"
            data-reserve={failure.busy ? text.reason : text.busy}
          >
            {failure.busy ? text.busy : text.reason}
          </h2>
          <DialogCloseButton
            label={text.close}
            className="channels-icon-action"
            onClick={close}
          />
        </header>
        {text.context !== undefined && (
          <RefreshContext value={text.context} announce={announceContext} />
        )}
        {text.success !== undefined && (
          <span className="list-announcement" aria-live="polite">
            {text.success}
          </span>
        )}
        <p data-reserve={text.reserveDetail}>{text.detail}</p>
        <button
          type="button"
          className="form-action"
          data-tone="primary"
          ref={retry}
          aria-disabled={blocked || undefined}
          {...pressStart}
          onKeyDown={(e) => guardButtonActivation(e, blocked)}
          onClick={
            blocked
              ? undefined
              : (event) => {
                  if (!startedDisabled(event))
                    failure.retry(event.detail === 0);
                }
          }
        >
          {failure.busy ? text.busy : workspaceCopy[language].retry}
        </button>
      </div>
    </WindowDialog>,
    document.body,
  );
}
