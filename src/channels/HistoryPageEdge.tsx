import { type Ref, useContext, useLayoutEffect, useRef, useState } from "react";
import type { EntryLanguage } from "../entry/language.ts";
import { PageEdge } from "./PageEdge.tsx";
import { PaneVisible } from "./pane-visible.ts";
import { useDelayedVisibility } from "./use-delayed-visibility.ts";
import { workspaceCopy } from "./workspace-copy.ts";
import type { HistoryPageFailure } from "./workspace-data.ts";
import "./list-loading.css";

const copy = {
  en: {
    offline: "no connection",
    server: "the server didn’t return the page",
    unknown: "",
  },
  ru: {
    offline: "нет связи",
    server: "сервер не вернул страницу",
    unknown: "",
  },
};

export function historyPageError(
  locale: EntryLanguage,
  description: string,
  reason: HistoryPageFailure,
) {
  const cause = copy[locale][reason];
  return cause ? `${description}: ${cause}` : `${description}.`;
}

type PageAction = {
  label: string;
  run: () => void;
  busy?: boolean;
  disabled?: boolean;
};

function HistoryPageAction({
  ref,
  label,
  run,
  busy,
  disabled,
  description,
}: PageAction & { description?: string; ref?: Ref<HTMLButtonElement> }) {
  return (
    <button
      ref={ref}
      className="page-edge__action text-action"
      type="button"
      aria-label={description ? `${description} ${label}` : undefined}
      disabled={disabled}
      aria-disabled={busy || undefined}
      onClick={(event) => {
        if (busy) return;
        if (
          event.detail === 0 ||
          event.currentTarget === document.activeElement
        )
          event.currentTarget
            .closest<HTMLElement>(".page-edge")
            ?.focus({ preventScroll: true });
        run();
      }}
    >
      {label}
    </button>
  );
}

export function HistoryPageEdge({
  marker,
  direction,
  locale,
  description,
  request,
  gapId,
  deferPending = false,
  failed = false,
  action,
}: {
  marker?: Ref<HTMLDivElement>;
  direction: "older" | "newer" | "up" | "down" | "gap";
  locale: EntryLanguage;
  description?: string;
  request?: object;
  gapId?: string;
  deferPending?: boolean;
  failed?: boolean;
  action?: PageAction;
}) {
  const channel = direction === "older" || direction === "newer";
  const visible = useContext(PaneVisible);
  // Keep the failed line as the sizing reference throughout its retry.
  const [failure, setFailure] = useState<string>();
  useLayoutEffect(() => {
    if (!request) setFailure(failed ? description : undefined);
  }, [request, failed, description]);
  const retrying = !!request && failure !== undefined;
  const delayed = useDelayedVisibility(visible && (request ?? false));
  // A reader can tab to an automatic page action during the delay.
  // Transfer focus before the sizing copy replaces the real button.
  const button = useRef<HTMLButtonElement>(null);
  const [ready, setReady] = useState<object>();
  useLayoutEffect(() => {
    if (delayed && button.current === document.activeElement)
      button.current
        ?.closest<HTMLElement>(".page-edge")
        ?.focus({ preventScroll: true });
    setReady(delayed ? request : undefined);
  }, [delayed, request]);
  const progress = (delayed && ready === request) || (visible && retrying);
  // A saved fragment may meet the linked reply on this very request.
  // Keep the boundary identifiable without flashing a disabled page action.
  if (deferPending && request && !retrying && !progress)
    return <div ref={marker} data-thread-edge={direction} aria-hidden="true" />;
  const text = workspaceCopy[locale];
  return (
    <PageEdge
      surface="history"
      ref={marker}
      className={direction === "gap" ? "timeline-gap" : undefined}
      data-history-gap={gapId}
      data-channel-edge={channel ? direction : undefined}
      data-thread-edge={channel || direction === "gap" ? undefined : direction}
      description={retrying ? failure : (description ?? "")}
      announce="status"
      loading={!!request}
      progress={progress ? text.loadingHistory : undefined}
      aria-busy={request && !progress ? true : undefined}
      failed={failed}
    >
      {retrying ? (
        <button
          type="button"
          className="page-edge__action text-action page-edge__retry-size"
          disabled
        >
          {text.retry}
        </button>
      ) : (
        action && (
          <HistoryPageAction
            {...action}
            ref={button}
            disabled={progress || action.disabled}
            busy={!!request || action.busy}
            description={description}
            label={failed ? text.retry : action.label}
          />
        )
      )}
    </PageEdge>
  );
}
