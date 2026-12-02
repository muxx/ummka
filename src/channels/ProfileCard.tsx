import {
  createContext,
  type ReactNode,
  type Ref,
  useEffect,
  useMemo,
  useState,
} from "react";
import type { TeamWorkspace } from "../entry/AccountTeamWindow.tsx";
import type { EntryLanguage } from "../entry/language.ts";
import type { ChannelProfile } from "../mattermost/channel-profiles.ts";
import { useAccountHourCycle } from "./display-preferences.ts";
import { ProfileAvatar } from "./ProfileAvatar.tsx";
import { firstGrapheme } from "./profile-initials.ts";
import { profileLocalClock, profileTimeCopy } from "./profile-local-time.ts";
import type { OwnPresence } from "./use-own-presence.ts";
import { workspaceCopy } from "./workspace-copy.ts";
import "./profile-card.css";

export const ProfileCardSettings = createContext<{
  readerZone?: string;
  workspace?: TeamWorkspace;
}>({});

const labels = {
  en: {
    bot: "Bot",
    guest: "Guest",
    admin: "System Admin",
    lastSeen: "Last online",
  },
  ru: {
    bot: "Бот",
    guest: "Гость",
    admin: "Системный администратор",
    lastSeen: "Был(а) в сети",
  },
};

export function ProfileCard({
  name,
  profile,
  title,
  username,
  note,
  language,
  presence,
  lastActiveTime,
  lastActivityAt,
  description,
  timeZone,
  readerZone,
  className,
  body,
  children,
}: {
  name?: string;
  profile?: ChannelProfile;
  title: string;
  username?: string;
  note?: string;
  language: EntryLanguage;
  presence?: OwnPresence;
  lastActiveTime?: boolean;
  lastActivityAt?: number;
  description?: string | null;
  timeZone?: string;
  readerZone?: string;
  className?: string;
  body?: Ref<HTMLDivElement>;
  children: ReactNode;
}) {
  const text = labels[language];
  const hourCycle = useAccountHourCycle();
  const lastSeen =
    lastActiveTime &&
    lastActivityAt &&
    lastActivityAt > 0 &&
    lastActivityAt < Date.now() - 60_000
      ? new Intl.DateTimeFormat(language, {
          dateStyle: "medium",
          timeStyle: "short",
          hourCycle,
        }).format(lastActivityAt)
      : undefined;
  return (
    <div
      className={
        className ? `profile-card-body ${className}` : "profile-card-body"
      }
      ref={body}
    >
      <div className="profile-card-identity">
        <span className="profile-card-portrait" data-presence={presence}>
          {presence && (
            <span className="profile-card-clock-description">
              {workspaceCopy[language].presence[presence]}
            </span>
          )}
          <span
            className="timeline-avatar profile-card-avatar"
            aria-hidden="true"
            data-empty={!name || undefined}
          >
            <ProfileAvatar profile={name ? profile : undefined}>
              {name && firstGrapheme(name)}
            </ProfileAvatar>
          </span>
        </span>
        <div>
          <h3>
            {title}
            {name && profile?.isBot && (
              <>
                {" "}
                <span className="profile-card-badge">{text.bot}</span>
              </>
            )}
            {name && profile?.cardDetails?.systemAdmin && (
              <>
                {" "}
                <span className="profile-card-badge">{text.admin}</span>
              </>
            )}
            {name && profile?.isGuest && (
              <>
                {" "}
                <span className="profile-card-badge">{text.guest}</span>
              </>
            )}
          </h3>
          {username && (
            <p>
              <bdi>@{username}</bdi>
            </p>
          )}
          {lastActiveTime && (
            <p className="profile-card-last-active">
              {lastSeen && (
                <>
                  {text.lastSeen}{" "}
                  <time dateTime={new Date(lastActivityAt ?? 0).toISOString()}>
                    {lastSeen}
                  </time>
                </>
              )}
            </p>
          )}
          {note && <p role="status">{note}</p>}
        </div>
      </div>
      {name && profile?.cardDetails?.email && (
        <p className="profile-card-email">{profile.cardDetails.email}</p>
      )}
      {description?.trim() && (
        <p className="profile-card-description">{description}</p>
      )}
      {timeZone && (
        <ProfileLocalTime
          language={language}
          timeZone={timeZone}
          readerZone={readerZone}
        />
      )}
      {children}
    </div>
  );
}

function ProfileLocalTime({
  language,
  timeZone,
  readerZone,
}: {
  language: EntryLanguage;
  timeZone: string;
  readerZone?: string;
}) {
  const hourCycle = useAccountHourCycle();
  const format = useMemo(
    () => profileLocalClock(language, timeZone, readerZone, hourCycle),
    [language, timeZone, readerZone, hourCycle],
  );
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      const time = Date.now();
      setNow(time);
      timer = setTimeout(tick, 60_000 - (time % 60_000));
    };
    tick();
    return () => clearTimeout(timer);
  }, []);
  const { clock, difference } = format(now);
  const text = profileTimeCopy[language];
  return (
    <p className="profile-card-local-time">
      <svg
        aria-hidden="true"
        width="14"
        height="14"
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      >
        <circle cx="10" cy="10" r="7.25" />
        <path d="M10 6v4l2.75 1.75" />
      </svg>
      <span>
        {text.title} <time dateTime={new Date(now).toISOString()}>{clock}</time>
      </span>
      {difference && (
        <span>
          <bdi aria-hidden="true">({difference})</bdi>
          <span className="profile-card-clock-description">
            {text.difference} {difference}
          </span>
        </span>
      )}
    </p>
  );
}
