import { useContext, useId, useLayoutEffect, useRef, useState } from "react";
import type { EntryLanguage } from "../entry/language.ts";
import {
  type NameFormat,
  teammateName,
} from "../mattermost/channel-profiles.ts";
import { MembersIcon } from "./ChannelInformationPanel.tsx";
import { ChannelListPosition } from "./ChannelListPosition.tsx";
import { ContextPanelHeader } from "./ContextPanelHeader.tsx";
import { CustomStatusName } from "./CustomUserStatus.tsx";
import type { Member, PageReading } from "./channel-list-reading.ts";
import { channelPanelBack } from "./context-panel-copy.ts";
import { PaneSizeToggle } from "./PaneWidthControls.tsx";
import { useProfileTrigger } from "./ParticipantProfileDialog.tsx";
import { ProfileAvatar } from "./ProfileAvatar.tsx";
import { PublishedMentionProfiles } from "./PublishedMention.tsx";
import { initials } from "./profile-initials.ts";
import { useChannelListControls } from "./use-channel-list-controls.tsx";
import { useChannelListPages } from "./use-channel-list-pages.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { authorsFor } from "./warm-author-profiles.ts";

const copy = {
  en: {
    title: "Members",
    close: "Close members",
    search: "Find a member",
    guest: "Guest",
    loading: "Loading members…",
    empty: "No members",
    noMatches: (term: string) => `No members match “${term}”`,
    hint: "Check the spelling or clear the field",
    denied: "No access to channel members",
    more: "Show more members",
  },
  ru: {
    title: "Участники",
    close: "Закрыть участников",
    search: "Найти участника",
    guest: "Гость",
    loading: "Загружаем участников…",
    empty: "Участников нет",
    noMatches: (term: string) => `Никого по запросу «${term}»`,
    hint: "Проверьте написание или очистите поле",
    denied: "Нет доступа к участникам",
    more: "Показать ещё участников",
  },
};
type Props = {
  account: Pick<WorkspaceConnection, "readChannelMemberDirectory">;
  channelId: string;
  history?: Map<string, PageReading<Member>>;
  name: string;
  language: EntryLanguage;
  nameFormat: NameFormat;
  online: boolean;
  back?: () => void;
  direct?: boolean;
  close: () => void;
  sessionIssue: (reason: "session" | "unauthorized") => void;
};
const memberId = (row: Member) => row.profile.id;

export function ChannelMembersPanel({
  account,
  channelId,
  history,
  language,
  nameFormat,
  sessionIssue,
  online,
  back,
  close,
  name,
  direct,
}: Props) {
  const [query, setQuery] = useState(
    () => history?.get(channelId)?.query ?? "",
  );
  const term = query.trim();
  const t = copy[language];
  const title = useId();
  const stateId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const reading = useChannelListPages({
    history,
    channelId,
    query: term,
    online,
    id: memberId,
    async load(page, signal) {
      const result = await account.readChannelMemberDirectory(
        channelId,
        term ? { kind: "search", term } : { kind: "page", page },
        signal,
      );
      return { page, rows: result.members, next: result.nextPage };
    },
    sessionIssue,
  });
  const { state, rows } = reading;
  const profileScope = useContext(PublishedMentionProfiles);
  const authors = profileScope && authorsFor(profileScope.account);
  const visibleMembers = useRef(null);
  useLayoutEffect(() => () => authors?.pin(visibleMembers, []), [authors]);
  useLayoutEffect(
    () => authors?.pin(visibleMembers, rows.map(memberId)),
    [authors, rows],
  );
  const denied = state.status === "denied";
  if (denied && query) setQuery("");
  const [canFilter, setCanFilter] = useState(Boolean(term || rows.length));
  if ((!online || denied) && canFilter) setCanFilter(false);
  else if (
    online &&
    !denied &&
    !canFilter &&
    (rows.length || (term && state.pages.length))
  )
    setCanFilter(true);
  const fieldLocked = !online || !canFilter;
  const controls = useChannelListControls({
    reading,
    scroll,
    heading,
    search,
    online,
    language,
    copy: t,
    stateId,
    empty: {
      title: term ? t.noMatches(term) : t.empty,
      message: term ? t.hint : undefined,
    },
  });
  useLayoutEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, []);
  return (
    <aside
      className="channels-thread channel-information channel-context-pane channel-members-panel"
      aria-labelledby={title}
    >
      <ContextPanelHeader
        id={title}
        heading={heading}
        icon={<MembersIcon />}
        title={t.title}
        subtitle={name}
        status={controls.headerStatus}
        back={{
          label:
            channelPanelBack[language][
              direct || !back ? "conversation" : "info"
            ],
          run: back ?? close,
          compactOnly: direct || !back,
        }}
        close={{ label: t.close, run: close }}
        actions={<PaneSizeToggle />}
      />
      <div
        className="channel-member-body"
        aria-busy={controls.loading || undefined}
      >
        {(!controls.empty || term) && (
          <label className="channel-member-search">
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              aria-hidden="true"
            >
              <circle cx="10" cy="10" r="6.5" />
              <path d="m15 15 6 6" />
            </svg>
            <input
              type="search"
              className="panel-text--body"
              ref={search}
              value={denied ? "" : query}
              readOnly={fieldLocked}
              aria-disabled={fieldLocked || undefined}
              aria-describedby={
                fieldLocked && controls.notice ? stateId : undefined
              }
              aria-label={t.search}
              placeholder={t.search}
              onChange={(e) => {
                if (fieldLocked) return;
                const value = e.currentTarget.value;
                setQuery(value);
                if (value.trim() !== term) history?.delete(channelId);
              }}
            />
          </label>
        )}
        <ChannelListPosition
          scroll={scroll}
          heading={heading}
          rows={rows}
          query={term}
          remember={reading.remember}
          start={reading.start}
        >
          <div
            data-update-content
            className="channel-member-results"
            ref={scroll}
          >
            {controls.top}
            {online && rows.length > 0 && (
              <ul className="channel-member-list">
                {rows.map((row) => (
                  <MemberRow
                    key={row.profile.id}
                    row={row}
                    language={language}
                    nameFormat={nameFormat}
                  />
                ))}
              </ul>
            )}
            {controls.bottom}
          </div>
        </ChannelListPosition>
      </div>
    </aside>
  );
}

function MemberRow({
  row,
  language,
  nameFormat,
}: {
  row: Member;
  language: EntryLanguage;
  nameFormat: NameFormat;
}) {
  const scope = useContext(PublishedMentionProfiles);
  const element = useRef<HTMLButtonElement>(null);
  const item = useRef<HTMLLIElement>(null);
  const { open, card } = useProfileTrigger(row.profile.id, scope, language, {
    key: row.profile.id,
    element,
    fallback: item,
  });
  const name = teammateName(row.profile, nameFormat);
  const content = (
    <>
      <span aria-hidden="true" className="timeline-avatar">
        <ProfileAvatar profile={row.profile}>{initials(name)}</ProfileAvatar>
      </span>
      <span>
        <strong>
          <CustomStatusName person={row.profile} language={language}>
            {name}
          </CustomStatusName>
        </strong>
        {(row.schemeGuest || row.profile.isGuest) && (
          <small className="channel-member-guest">{copy[language].guest}</small>
        )}
        <span className="channel-member-handle">@{row.profile.username}</span>
      </span>
    </>
  );
  return (
    <li ref={item} data-channel-list-row={row.profile.id} tabIndex={-1}>
      {open ? (
        <button
          className="channel-member-row"
          type="button"
          ref={element}
          aria-haspopup="dialog"
          onClick={(event) => open(event.currentTarget)}
        >
          {content}
        </button>
      ) : (
        <span className="channel-member-row">{content}</span>
      )}
      {card}
    </li>
  );
}
