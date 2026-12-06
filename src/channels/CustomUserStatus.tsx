import {
  type ReactNode,
  useCallback,
  useContext,
  useMemo,
  useSyncExternalStore,
} from "react";
import type { EntryLanguage } from "../entry/language.ts";
import type { StatusPerson } from "../mattermost/custom-user-status.ts";
import { useAccountHourCycle } from "./display-preferences.ts";
import { PublishedInlineEmoji } from "./PublishedInlineEmoji.tsx";
import { ProfileCardSettings } from "./profile-card-settings.ts";
import "./custom-user-status.css";

const expiries = new Map<number, Set<() => void>>();
const unsubscribe = () => {};
let timer: ReturnType<typeof setTimeout> | undefined;

function scheduleExpiry() {
  clearTimeout(timer);
  if (!expiries.size) return;
  const next = Math.min(...expiries.keys());
  timer = setTimeout(
    () => {
      const now = Date.now();
      for (const [expiry, listeners] of expiries) {
        if (expiry > now) continue;
        expiries.delete(expiry);
        for (const listener of listeners) listener();
      }
      scheduleExpiry();
    },
    Math.min(Math.max(0, next - Date.now()), 2_147_483_647),
  );
}

function watchExpiry(expiry: number, listener: () => void) {
  let listeners = expiries.get(expiry);
  if (!listeners) {
    listeners = new Set();
    expiries.set(expiry, listeners);
    scheduleExpiry();
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (!listeners.size && expiries.get(expiry) === listeners) {
      expiries.delete(expiry);
      scheduleExpiry();
    }
  };
}

function statusExpiry(
  expiry: number,
  language: EntryLanguage,
  timeZone?: string,
  hourCycle?: "h12" | "h23",
) {
  const calendar = new Intl.DateTimeFormat("en-US", {
    year: "numeric",
    month: "numeric",
    day: "numeric",
    timeZone,
  });
  function dayInZone(value: number) {
    const { year, month, day } = Object.fromEntries(
      calendar
        .formatToParts(value)
        .map(({ type, value }) => [type, Number(value)]),
    );
    return { year, start: Date.UTC(year, month - 1, day) };
  }
  const today = dayInZone(Date.now());
  const end = dayInZone(expiry);
  const days = (end.start - today.start) / 86_400_000;
  const time = new Intl.DateTimeFormat(language, {
    hour:
      hourCycle === "h23" || (hourCycle === undefined && language === "ru")
        ? "2-digit"
        : "numeric",
    minute: "2-digit",
    hourCycle,
    timeZone,
  }).format(expiry);
  if (!days) return language === "ru" ? `До ${time}` : `Until ${time}`;
  const date =
    days === 1
      ? language === "ru"
        ? "завтра"
        : "Tomorrow"
      : new Intl.DateTimeFormat(language, {
          month: "long",
          day: "numeric",
          year: today.year === end.year ? undefined : "numeric",
          timeZone,
        }).format(expiry);
  return language === "ru" ? `До ${date}, ${time}` : `Until ${date} at ${time}`;
}

export function useCustomUserStatus(
  person: StatusPerson | undefined,
  language: EntryLanguage,
) {
  const { statusProfiles: profiles, readerZone } =
    useContext(ProfileCardSettings);
  const hourCycle = useAccountHourCycle();
  const id = person?.id;
  const status = useSyncExternalStore(
    useCallback(
      (listener) =>
        id && profiles ? profiles.subscribeStatus(id, listener) : unsubscribe,
      [id, profiles],
    ),
    () => (person && profiles ? profiles.statusFor(person) : null),
  );
  const expiry = status?.expiresAt ?? null;
  const expired = useSyncExternalStore(
    useCallback(
      (listener) =>
        expiry === null || expiry <= Date.now()
          ? unsubscribe
          : watchExpiry(expiry, listener),
      [expiry],
    ),
    () => expiry !== null && expiry <= Date.now(),
  );
  return useMemo(() => {
    if (!status || expired) return null;
    const until =
      expiry === null
        ? undefined
        : statusExpiry(expiry, language, readerZone, hourCycle);
    const label = status.text || `:${status.emoji}:`;
    const description = until ? `${label}\n${until}` : label;
    return { ...status, until, label, description };
  }, [status, expired, expiry, language, readerZone, hourCycle]);
}

type VisibleStatus = ReturnType<typeof useCustomUserStatus>;

export function CustomStatusMark({ status }: { status: VisibleStatus }) {
  if (!status) return null;
  return (
    <span
      className="custom-user-status-mark"
      aria-hidden="true"
      data-tooltip={status.description}
    >
      <PublishedInlineEmoji name={status.emoji} literal="" />
    </span>
  );
}

export function CustomStatusName({
  person,
  language,
  children,
  descriptionId,
}: {
  person?: StatusPerson;
  language: EntryLanguage;
  children: ReactNode;
  descriptionId?: string;
}) {
  const status = useCustomUserStatus(person, language);
  if (!status) return children;
  return (
    <span className="custom-user-status-name">
      <bdi>{children}</bdi>
      <CustomStatusMark status={status} />
      <span
        className="inbox-sr"
        id={descriptionId}
        hidden={Boolean(descriptionId)}
      >
        {status.description}
      </span>
    </span>
  );
}

export function CustomStatusDetail({
  person,
  language,
}: {
  person?: StatusPerson;
  language: EntryLanguage;
}) {
  const status = useCustomUserStatus(person, language);
  if (!status) return null;
  return (
    <div className="custom-user-status-detail">
      <span className="custom-user-status-emoji" aria-hidden="true">
        <PublishedInlineEmoji name={status.emoji} literal="" />
      </span>
      <div>
        <bdi>{status.label}</bdi>
        {status.expiresAt !== null && (
          <time dateTime={new Date(status.expiresAt).toISOString()}>
            {status.until}
          </time>
        )}
      </div>
    </div>
  );
}
