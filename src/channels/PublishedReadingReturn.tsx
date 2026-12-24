import {
  isAndroid,
  targetPlatform,
  usesCommandKey,
} from "../build-platform.ts";
import type { EntryLanguage } from "../entry/language.ts";
import type { MessageNavigation } from "../entry/use-message-navigation.tsx";
import "./published-reading-return.css";

type Notice = NonNullable<MessageNavigation["readingReturn"]>["notice"];
const copy = {
  en: {
    back: "Back",
    source: (label: string) => `Back to link: ${label}`,
    busy: "Opening…",
    retry: "Try again",
    offline: "Couldn’t go back: you’re offline",
    failed: "Couldn’t go back",
    unavailable: "Message unavailable",
    skipped: "Previous screen unavailable. Opened an earlier one.",
    noPrevious: "Previous screen unavailable",
    edited: "The link is gone because the message was edited",
    unmatchedLink: "Couldn’t identify the original link in the message",
  },
  ru: {
    back: "Назад",
    source: (label: string) => `Вернуться к ссылке: ${label}`,
    busy: "Открываем…",
    retry: "Повторить",
    offline: "Не вернулись: нет связи",
    failed: "Не удалось вернуться",
    unavailable: "Сообщение недоступно",
    skipped: "Прошлый экран недоступен. Открыли более ранний.",
    noPrevious: "Прошлый экран недоступен",
    edited: "Ссылки здесь больше нет: сообщение изменили",
    unmatchedLink: "Не удалось найти исходное вхождение ссылки в сообщении",
  },
};

export function PublishedReadingStatus({
  notice,
  language,
}: {
  notice: Notice;
  language: EntryLanguage;
}) {
  if (!notice || notice === "busy") return null;
  return (
    <span
      id="reading-status"
      role="status"
      tabIndex={-1}
      className="published-reading-status"
      data-retry={notice === "offline" || notice === "failed" || undefined}
    >
      {copy[language][notice]}
    </span>
  );
}

export function GlobalBack({
  language,
  source,
  link,
  label,
  notice,
  blocked,
  run,
}: {
  language: EntryLanguage;
  source?: string;
  link: boolean;
  label?: string;
  notice?: Notice;
  blocked: boolean;
  run: (() => void) | null;
}) {
  const text = copy[language];
  const command = usesCommandKey || targetPlatform === "ios";
  const busy = notice === "busy";
  const retry = notice === "offline" || notice === "failed";
  const title = isAndroid
    ? undefined
    : `${text.back} · ${command ? "⌘ [" : "Alt ←"}`;
  const name = retry
    ? text.retry
    : (label ??
      (link
        ? text.source(
            source?.replace(" · ", ", ") ||
              (language === "ru" ? "сообщение" : "message"),
          )
        : source
          ? `${text.back}: ${source}`
          : text.back));
  return (
    <button
      type="button"
      className="global-back"
      data-tooltip={title}
      aria-label={name}
      disabled={!run}
      aria-busy={busy || undefined}
      aria-disabled={blocked || busy || undefined}
      aria-describedby={retry ? "reading-status" : undefined}
      aria-keyshortcuts={
        isAndroid ? undefined : command ? "Meta+[" : "Alt+ArrowLeft"
      }
      tabIndex={blocked ? -1 : undefined}
      onPointerDown={(event) => {
        if (blocked) event.preventDefault();
      }}
      onClick={() => {
        if (!blocked && !busy) run?.();
      }}
    >
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M5 12h14M5 12l6 6m-6-6 6-6" />
      </svg>
    </button>
  );
}
