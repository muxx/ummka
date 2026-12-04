import type { Ref } from "react";
import type { EntryLanguage } from "../entry/language.ts";
import { workspaceCopy } from "./workspace-copy.ts";
import type { HistoryPageFailure } from "./workspace-data.ts";
import "./history-page-edge.css";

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

export function HistoryPageAction({
  label,
  run,
  busy,
  disabled,
  description,
}: PageAction & { description?: string }) {
  return (
    <button
      className="history-page-edge__action"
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
          event.currentTarget.parentElement?.focus({ preventScroll: true });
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
  loading = false,
  failed = false,
  action,
}: {
  marker?: Ref<HTMLDivElement>;
  direction: "older" | "newer" | "up" | "down";
  locale: EntryLanguage;
  description?: string;
  loading?: boolean;
  failed?: boolean;
  action?: PageAction;
}) {
  const channel = direction === "older" || direction === "newer";
  const retry = workspaceCopy[locale].retry;
  return (
    <div
      ref={marker}
      className={`history-page-edge${channel ? " history-page-edge--channel" : ""}`}
      data-channel-edge={channel ? direction : undefined}
      data-thread-edge={channel ? undefined : direction}
      data-loading={loading || undefined}
      data-failed={failed || undefined}
      tabIndex={-1}
    >
      <span className="history-page-edge__caption" role="status">
        {description}
      </span>
      {action && !loading && (
        <HistoryPageAction
          {...action}
          description={description}
          label={failed ? retry : action.label}
        />
      )}
    </div>
  );
}
