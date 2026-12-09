import { useContext, useId, useLayoutEffect, useRef, useState } from "react";
import { isMobile } from "../build-platform.ts";
import { guardButtonActivation } from "../controls/button-activation.ts";
import {
  useDialogViewport,
  useModalDialog,
  WindowDialog,
} from "../controls/WindowDialog.tsx";
import type { EntryLanguage } from "../entry/language.ts";
import {
  type NameFormat,
  teammateName,
} from "../mattermost/channel-profiles.ts";
import { ChannelListPosition } from "./ChannelListPosition.tsx";
import { ContextPanelHeader } from "./ContextPanelHeader.tsx";
import {
  type ProfileTriggerScope,
  useProfileTrigger,
} from "./ParticipantProfileDialog.tsx";
import { ProfileAvatar } from "./ProfileAvatar.tsx";
import { PublishedMentionProfiles } from "./PublishedMention.tsx";
import { initials } from "./profile-initials.ts";
import { SearchMark } from "./SearchMark.tsx";
import { useChannelListControls } from "./use-channel-list-controls.tsx";
import { useChannelListPages } from "./use-channel-list-pages.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { authorsFor } from "./warm-author-profiles.ts";
import "./team-members-dialog.css";

export const teamMembersCopy = {
  en: {
    title: "Team members",
    profileUnavailable: "Profile unavailable",
    search: "Find a team member",
    placeholder: "Name or @username",
    more: "Show more",
    loading: "Loading team members…",
    denied: "You don’t have access to the team members.",
    empty: "No team members",
    noMatches: "No matches",
    admin: "Admin",
    guest: "Guest",
    close: "Close",
  },
  ru: {
    title: "Участники команды",
    profileUnavailable: "Профиль недоступен",
    search: "Найти участника",
    placeholder: "Имя или @имя пользователя",
    more: "Показать ещё",
    loading: "Загружаем участников команды…",
    denied: "У вас нет доступа к составу команды.",
    empty: "В команде пока нет участников",
    noMatches: "Совпадений нет",
    admin: "Админ",
    guest: "Гость",
    close: "Закрыть",
  },
};

type Member = Awaited<
  ReturnType<WorkspaceConnection["readTeamMemberDirectory"]>
>["members"][number];
const memberId = ({ profile }: Member) => profile.id;

export function TeamMembersDialog({
  account,
  teamId,
  name,
  nameFormat,
  language,
  compact,
  online,
  opener,
  close,
  chooseConversation,
  sessionIssue,
}: {
  account: Pick<WorkspaceConnection, "readTeamMemberDirectory">;
  teamId: string;
  name: string;
  nameFormat: NameFormat;
  language: EntryLanguage;
  compact: boolean;
  online: boolean;
  opener: HTMLButtonElement;
  close: () => void;
  chooseConversation: ProfileTriggerScope["destination"]["choose"];
  sessionIssue: (reason: "session" | "unauthorized") => void;
}) {
  const text = teamMembersCopy[language];
  const title = useId();
  const stateId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const restoreOpener = useRef(true);
  const heading = useRef<HTMLHeadingElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const term = query.trim().replace(/^@/u, "");
  const reading = useChannelListPages({
    channelId: teamId,
    query: term,
    online,
    owner: account,
    id: memberId,
    async load(page, signal) {
      const { members, nextPage } = await account.readTeamMemberDirectory(
        teamId,
        term ? { kind: "search", term } : { kind: "page", page },
        signal,
      );
      return { page, rows: members, next: nextPage };
    },
    sessionIssue,
  });
  const scope = useContext(PublishedMentionProfiles);
  const profileScope = scope && {
    ...scope,
    destination: {
      ...scope.destination,
      choose: (
        room: Parameters<typeof chooseConversation>[0],
        origin: HTMLElement | null,
      ) => {
        restoreOpener.current = false;
        close();
        chooseConversation(room, origin);
      },
    },
  };
  const authors = scope && authorsFor(scope.account);
  const pinned = useRef(null);
  const { rows } = reading;
  useLayoutEffect(() => () => authors?.pin(pinned, []), [authors]);
  useLayoutEffect(
    () => authors?.pin(pinned, rows.map(memberId)),
    [authors, rows],
  );
  useModalDialog(dialog, isMobile ? heading : search, { preventScroll: true });
  useDialogViewport(dialog);
  useLayoutEffect(
    () => () => {
      if (restoreOpener.current) opener.focus({ preventScroll: true });
    },
    [opener],
  );
  const controls = useChannelListControls({
    reading,
    automatic: false,
    scroll,
    heading,
    search,
    online,
    language,
    copy: text,
    stateId,
    empty: { title: term ? text.noMatches : text.empty },
  });
  const denied = reading.state.status === "denied";
  if (denied && query) setQuery("");
  return (
    <WindowDialog
      ref={dialog}
      presentation={compact ? "screen" : "popover"}
      className="modal-layout recipient-picker team-member-picker"
      aria-labelledby={title}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      onBackdropDismiss={close}
    >
      <ContextPanelHeader
        id={title}
        heading={heading}
        title={text.title}
        subtitle={name}
        close={{ label: text.close, run: close, compact: true }}
        dialog
      />
      <label className="recipient-picker__search">
        <SearchMark />
        <input
          type="search"
          ref={search}
          value={denied ? "" : query}
          aria-label={text.search}
          placeholder={text.placeholder}
          readOnly={!online || denied}
          aria-disabled={!online || denied || undefined}
          aria-describedby={!online || denied ? stateId : undefined}
          onChange={(event) => setQuery(event.target.value)}
        />
      </label>
      <ChannelListPosition
        scroll={scroll}
        heading={heading}
        rows={rows}
        query={term}
        remember={reading.remember}
      >
        <div
          ref={scroll}
          className="modal-scroll recipient-picker__results"
          aria-busy={controls.loading || undefined}
        >
          {controls.top}
          {online && rows.length > 0 && (
            <ul className="channel-member-list">
              {rows.map((member) => (
                <TeamMemberRow
                  key={member.profile.id}
                  member={member}
                  scope={profileScope}
                  language={language}
                  nameFormat={nameFormat}
                />
              ))}
            </ul>
          )}
          {controls.bottom}
        </div>
      </ChannelListPosition>
    </WindowDialog>
  );
}

function TeamMemberRow({
  member,
  scope,
  language,
  nameFormat,
}: {
  member: Member;
  scope: ProfileTriggerScope | null;
  language: EntryLanguage;
  nameFormat: NameFormat;
}) {
  const { profile: listed, role } = member;
  const authors = scope && authorsFor(scope.account);
  const confirmed = authors?.confirmed(listed.id);
  const listedAt = listed.updateAt ?? 0;
  const confirmedAt = confirmed?.updateAt ?? 0;
  const profile =
    confirmed &&
    (confirmedAt > listedAt ||
      (confirmedAt === listedAt && authors?.deniedThrough(listed.id)))
      ? confirmed
      : listed;
  const text = teamMembersCopy[language];
  const button = useRef<HTMLButtonElement>(null);
  const { open, card, sourceDenied } = useProfileTrigger(
    profile.id,
    scope,
    language,
    {
      key: profile.id,
      element: button,
    },
  );
  const name = teammateName(profile, nameFormat);
  const label =
    role.kind === "known"
      ? role.schemeAdmin
        ? text.admin
        : role.schemeGuest
          ? text.guest
          : undefined
      : undefined;
  return (
    <li data-channel-list-row={profile.id}>
      <button
        type="button"
        className="channel-member-row"
        ref={button}
        aria-haspopup={sourceDenied ? undefined : "dialog"}
        aria-disabled={!open || undefined}
        tabIndex={sourceDenied ? -1 : undefined}
        onKeyDown={(event) => guardButtonActivation(event, !open)}
        onClick={(event) => open?.(event.currentTarget)}
      >
        {sourceDenied ? (
          text.profileUnavailable
        ) : (
          <>
            <span aria-hidden="true" className="timeline-avatar">
              <ProfileAvatar profile={profile}>{initials(name)}</ProfileAvatar>
            </span>
            <span>
              <span className="team-member-name">
                <strong>{name}</strong>
                {label && (
                  <small className="channel-member-guest">{label}</small>
                )}
              </span>
              <span className="channel-member-handle">@{profile.username}</span>
            </span>
          </>
        )}
      </button>
      {card}
    </li>
  );
}
