import {
  type KeyboardEvent,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useDialogViewport, WindowDialog } from "../controls/WindowDialog.tsx";
import type { EntryLanguage } from "../entry/language.ts";
import {
  type ChannelProfile,
  indexChannelProfiles,
  isDeactivated,
  type NameFormat,
  teammateName,
} from "../mattermost/channel-profiles.ts";
import { recentConversations } from "../mattermost/known-conversation-search.ts";
import type { SavedProfiles } from "../mattermost/native-rest.ts";
import type { TeamSidebar } from "../mattermost/team-sidebar.ts";
import { CustomStatusName } from "./CustomUserStatus.tsx";
import { DirectoryChannelIcon } from "./DirectoryChannelIcon.tsx";
import { PaneActionIcon } from "./PaneActionIcon.tsx";
import { PanelRetry, PanelState } from "./PanelState.tsx";
import { ProfileAvatar } from "./ProfileAvatar.tsx";
import { initials } from "./profile-initials.ts";
import { startConversationCopy } from "./start-conversation-copy.ts";
import { useConversationRecipientPages } from "./use-conversation-recipient-pages.ts";
import { useKnownConversationProfiles } from "./use-known-conversation-profiles.ts";
import { useRecipientConversationOpening } from "./use-recipient-conversation-opening.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { type WorkspaceRead, workspaceFailure } from "./workspace-data.ts";
import "./start-conversation.css";

type Room = TeamSidebar["data"]["channels"][number];
// A directory page and a history lookup can finish in either order.
// Require a later profile update to supersede a known deactivation.
function deactivatedSince(
  person: ChannelProfile,
  history: ChannelProfile | undefined,
) {
  return (
    history &&
    isDeactivated(history) &&
    Math.max(history.deleteAt ?? 0, history.updateAt ?? 0) >=
      (person.updateAt ?? 0)
  );
}

type Roster =
  | { kind: "loading" | "retrying" | "incomplete" | "denied" }
  | { kind: "ready"; profiles: ChannelProfile[] };
export function StartConversationDialog({
  account,
  visible,
  origin,
  teamId,
  userId,
  language,
  format,
  online,
  directory,
  refresh,
  choose,
  dismiss,
  sessionIssue,
}: {
  account: Pick<
    WorkspaceConnection,
    "readConversationRecipients" | "openRecipientConversation"
  > &
    Partial<
      Pick<
        WorkspaceConnection,
        "lifetime" | "readSavedProfiles" | "refreshSavedProfiles"
      >
    >;
  visible?: SavedProfiles;
  origin?: {
    id: string;
    read: WorkspaceConnection["readPrivateConversationRoster"];
  };
  teamId: string;
  userId: string;
  language: EntryLanguage;
  format: NameFormat;
  online: boolean;
  directory: WorkspaceRead<TeamSidebar>;
  refresh: () => void;
  choose: (room: Room) => void;
  dismiss: () => void;
  sessionIssue: (issue: "session" | "unauthorized") => void;
}) {
  const text = startConversationCopy[language];
  const title = useId();
  const description = useId();
  const statusId = useId();
  const rosterStatusId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const scroll = useRef<HTMLElement>(null);
  const composing = useRef(false);
  const focusedRecipient = useRef<HTMLInputElement>(null);
  const retry = useRef<HTMLButtonElement>(null);
  const retryRoster = useRef<HTMLButtonElement>(null);
  const primary = useRef<HTMLButtonElement>(null);
  const closed = useRef(false);
  const [rawTerm, setRawTerm] = useState("");
  const [selected, setSelected] = useState(
    () => new Map<string, ChannelProfile>(),
  );
  const [pinned, setPinned] = useState<string[]>([]);
  const [roster, setRoster] = useState<Roster>({ kind: "loading" });
  const [rosterAttempt, setRosterAttempt] = useState(0);
  const recipient = useRecipientConversationOpening({
    account,
    userId,
    directory,
    refresh,
    choose: close,
    sessionIssue,
    language,
    regroup: Boolean(origin),
  });
  const { opening, stop } = recipient;
  const rosterReady = !origin || roster.kind === "ready";
  const rosterDenied = Boolean(origin && roster.kind === "denied");
  const rosterStatus = rosterReady
    ? null
    : rosterDenied
      ? "denied"
      : online
        ? roster.kind
        : "offline";
  const sameGroup =
    roster.kind === "ready" &&
    roster.profiles.length === selected.size &&
    roster.profiles.every(({ id }) => selected.has(id));
  const pages = useConversationRecipientPages(
    account,
    teamId,
    online && rosterReady,
    sessionIssue,
  );
  const { state, page } = pages;
  const blocked =
    !rosterReady ||
    opening.kind !== "pick" ||
    state.status === "offline" ||
    state.status === "denied";
  const busy = opening.kind === "creating" || opening.kind === "checking";
  const canSubmit =
    online &&
    rosterReady &&
    state.status !== "denied" &&
    (selected.size > 0 || sameGroup) &&
    !busy;
  const { id: originId, read: readRoster } = origin ?? {};
  const onSessionIssue = useEffectEvent(sessionIssue);
  const focusSearch = useEffectEvent(() => {
    const target =
      origin && window.matchMedia("(max-width: 740px)").matches
        ? scroll.current
        : field.current;
    target?.focus({ preventScroll: true });
  });

  useEffect(() => {
    if (!readRoster || !originId || !online || rosterReady || rosterDenied)
      return;
    const controller = new AbortController();
    const { signal } = controller;
    const current = () => !signal.aborted && !closed.current;
    setRoster({ kind: rosterAttempt ? "retrying" : "loading" });
    void readRoster(originId, signal).then(
      (result) => {
        if (!current()) return;
        if (result.kind !== "G") {
          setRoster({ kind: "incomplete" });
          return;
        }
        setSelected(
          new Map(result.profiles.map((person) => [person.id, person])),
        );
        setRoster({ kind: "ready", profiles: result.profiles });
      },
      (error: unknown) => {
        if (!current()) return;
        const issue = workspaceFailure(error, "network");
        if (issue === "session" || issue === "unauthorized")
          onSessionIssue(issue);
        setRoster({
          kind:
            issue === "network" || issue === "storage"
              ? "incomplete"
              : "denied",
        });
      },
    );
    return () => controller.abort();
  }, [readRoster, originId, online, rosterAttempt, rosterReady, rosterDenied]);

  useDialogViewport(dialog);
  useLayoutEffect(() => {
    const modal = dialog.current;
    closed.current = false;
    modal?.showModal();
    focusSearch();
    return () => {
      closed.current = true;
      modal?.close();
    };
  }, []);

  useLayoutEffect(() => {
    if (!originId) return;
    if (rosterDenied) primary.current?.focus({ preventScroll: true });
    else if (rosterStatus === "incomplete")
      retryRoster.current?.focus({ preventScroll: true });
    else if (rosterReady) focusSearch();
  }, [originId, rosterDenied, rosterStatus, rosterReady]);

  useLayoutEffect(() => {
    if (!state.focus || blocked) return;
    if (state.focus === "retry") retry.current?.focus();
    else if (state.focus === "search") focusSearch();
    else
      scroll.current
        ?.querySelector<HTMLInputElement>(`[data-recipient="${state.focus}"]`)
        ?.focus();
  }, [state, blocked]);

  // A checkbox can move between People and Recent when its pin is removed
  // or saved conversations arrive. React remounts it under the new parent.
  useLayoutEffect(() => {
    const input = focusedRecipient.current;
    if (!input || input.isConnected) return;
    focusedRecipient.current = null;
    if (!blocked && document.activeElement === document.body) {
      const next = scroll.current?.querySelector<HTMLInputElement>(
        `[data-recipient="${input.dataset.recipient}"]`,
      );
      if (next) next.focus();
      else focusSearch();
    }
  });

  function close(room?: Room) {
    if (closed.current) return;
    closed.current = true;
    stop();
    dialog.current?.close();
    if (room) choose(room);
    else dismiss();
  }
  function allowed(id: string, selection = selected) {
    return (
      !blocked &&
      (!origin || id !== userId) &&
      (selection.has(id) ||
        (id === userId
          ? selection.size === 0
          : !selection.has(userId) && selection.size < 7))
    );
  }
  function toggle(person: ChannelProfile) {
    if (!allowed(person.id)) return;
    recipient.reset();
    setSelected((selection) => {
      if (!allowed(person.id, selection)) return selection;
      const next = new Map(selection);
      if (!next.delete(person.id)) next.set(person.id, person);
      return next;
    });
  }
  function open() {
    if (closed.current || (!canSubmit && !rosterDenied)) return;
    if (rosterDenied || sameGroup) {
      close();
      return;
    }
    void recipient.open(Array.from(selected.keys()));
  }

  const channels = origin ? undefined : directory.value?.data.channels;
  const { resolved } = useKnownConversationProfiles(
    account,
    channels,
    userId,
    sessionIssue,
    online && state.status !== "denied"
      ? pages.term
        ? "search"
        : "recent"
      : undefined,
  );
  const saved = origin ? undefined : (resolved?.profiles ?? visible);
  const eligible = useMemo(
    () =>
      state.profiles.filter(
        (person) => !deactivatedSince(person, saved?.profiles[person.id]),
      ),
    [state.profiles, saved],
  );
  const profiles = useMemo(
    () =>
      indexChannelProfiles(
        [...Object.values(saved?.profiles ?? {}), ...eligible],
        saved?.usernames,
      ),
    [saved, eligible],
  );
  useLayoutEffect(() => {
    if (!saved || !selected.size) return;
    const keep = Array.from(selected).filter(
      ([id, person]) => !deactivatedSince(person, profiles.byId.get(id)),
    );
    if (keep.length !== selected.size) setSelected(new Map(keep));
  }, [profiles, saved, selected]);
  const recent = useMemo(() => {
    if (!channels || !online || state.status === "denied") return [];
    return recentConversations(
      channels,
      profiles,
      userId,
      format,
      language,
      pages.term,
    );
  }, [
    channels,
    online,
    state.status,
    profiles,
    userId,
    format,
    language,
    pages.term,
  ]);
  const people = new Map<string, ChannelProfile>();
  if (
    rosterReady &&
    state.status !== "denied" &&
    (state.status !== "offline" || origin)
  )
    for (const id of origin ? selected.keys() : pinned) {
      const person = selected.get(id);
      if (person) people.set(id, person);
    }
  const chats = recent.filter(
    (row) => !row.profile || !people.has(row.profile.id),
  );
  const candidates = new Map(eligible.map((p) => [p.id, p]));
  const options = new Map(candidates);
  for (const { profile } of chats) if (profile) options.delete(profile.id);
  if (rosterReady)
    for (const person of [...options.values()].sort((a, b) =>
      a.username.localeCompare(b.username, language),
    ))
      if (!origin || person.id !== userId) people.set(person.id, person);
  function checkbox(person: ChannelProfile, chat: boolean) {
    const self = person.id === userId,
      name = teammateName(person, format),
      available = allowed(person.id);
    return (
      <input
        type="checkbox"
        id={`${statusId}-select-${person.id}`}
        data-recipient={person.id}
        onFocus={(event) => {
          focusedRecipient.current = event.currentTarget;
        }}
        checked={selected.has(person.id)}
        aria-label={
          (chat ? text.select + " " : "") + name + (self ? " " + text.you : "")
        }
        aria-disabled={!available || undefined}
        aria-describedby={[
          !available && statusId,
          !chat && `${statusId}-${person.id}`,
        ]
          .filter(Boolean)
          .join(" ")}
        onClick={(event) => {
          if (!available) event.preventDefault();
        }}
        onChange={() => toggle(person)}
      />
    );
  }
  function avatar(profile: ChannelProfile, name: string) {
    return (
      <span className="recipient-picker__avatar" aria-hidden="true">
        <ProfileAvatar profile={profile}>
          {Array.from(initials(name))[0]}
        </ProfileAvatar>
      </span>
    );
  }
  function navigate(event: KeyboardEvent) {
    if (
      event.nativeEvent.isComposing ||
      event.keyCode === 229 ||
      composing.current
    )
      return;
    const { key, target } = event;
    if (
      key === "Enter" &&
      target instanceof HTMLInputElement &&
      target.type === "checkbox"
    ) {
      event.preventDefault();
      target.click();
      return;
    }
    if ((key !== "ArrowDown" && key !== "ArrowUp") || !scroll.current) return;
    const items = Array.from(
      scroll.current.querySelectorAll<HTMLElement>(
        "input:not([aria-disabled=true]), button:not(:disabled)",
      ),
    );
    const index = items.indexOf(target as HTMLElement);
    if (index < 0 && target !== field.current) return;
    const next =
      key === "ArrowDown"
        ? items[index + 1]
        : index > 0
          ? items[index - 1]
          : field.current;
    if (next) {
      event.preventDefault();
      next.focus();
    }
  }
  const note = rosterStatus
    ? rosterStatus === "loading" || rosterStatus === "retrying"
      ? text.regroup.selectionLoading
      : ""
    : sameGroup
      ? text.regroup.same
      : selectionNotice(
          opening,
          selected.size,
          selected.has(userId),
          text,
          origin ? text.regroup.empty : text.noSelection,
        );
  const notice = readNotice(
    state.status,
    page,
    rawTerm.trim(),
    people.size + chats.length,
    state.nextPage,
    text,
  );
  const pageAction =
    state.status === "failed" ||
    (state.status === "ready" && state.nextPage !== null);
  const retryingRoster = rosterStatus === "retrying";
  const rosterMessage =
    rosterStatus === "denied"
      ? text.regroup.denied
      : rosterStatus === "offline"
        ? text.offline
        : rosterStatus === "loading"
          ? text.regroup.loading
          : text.regroup.incomplete;
  const primaryDescription = rosterDenied
    ? undefined
    : rosterStatus && !note
      ? rosterStatusId
      : statusId;
  return (
    <WindowDialog
      presentation="screen"
      ref={dialog}
      className="modal-layout recipient-picker window-dialog--navigation-insets"
      aria-labelledby={title}
      aria-describedby={origin ? description : undefined}
      data-group-picker={origin ? true : undefined}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <header className="recipient-picker__header">
        <button
          type="button"
          className="recipient-picker__back channels-icon-action"
          aria-label={text.back}
          hidden={rosterDenied}
          onClick={() => close()}
        >
          <svg
            aria-hidden="true"
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.65"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="m13 6-6 6 6 6M7 12h13" />
          </svg>
        </button>
        {origin ? (
          <div className="recipient-picker__heading">
            <h2 id={title}>{text.regroup.title}</h2>
            <p id={description}>{text.regroup.note}</p>
          </div>
        ) : (
          <h2 id={title}>{text.title}</h2>
        )}
        <button
          type="button"
          className="recipient-picker__close channels-icon-action"
          aria-label={text.close}
          hidden={rosterDenied}
          onClick={() => close()}
        >
          <svg
            aria-hidden="true"
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.65"
            strokeLinecap="round"
          >
            <path d="m6 6 12 12M18 6 6 18" />
          </svg>
        </button>
      </header>
      {!rosterDenied && (
        <label className="recipient-picker__search">
          <svg
            aria-hidden="true"
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.65"
            strokeLinecap="round"
          >
            <circle cx="10" cy="10" r="6.5" />
            <path d="m15 15 6 6" />
          </svg>
          <input
            ref={field}
            onCompositionStart={() => {
              composing.current = true;
            }}
            onCompositionEnd={() => {
              composing.current = false;
            }}
            onBlur={() => {
              composing.current = false;
            }}
            onKeyDown={navigate}
            type="search"
            aria-label={text.field}
            placeholder={text.placeholder}
            readOnly={blocked}
            aria-disabled={blocked || undefined}
            value={rawTerm}
            onChange={(event) => {
              if (blocked) return;
              const raw = event.currentTarget.value;
              const term = raw.trim().replace(/^@/u, "").trim();
              setRawTerm(raw);
              if (pages.term === term) return;
              if (!origin) {
                if (term) setPinned([]);
                else if (pages.term) setPinned(Array.from(selected.keys()));
              }
              if (scroll.current) scroll.current.scrollTop = 0;
              pages.search(term);
            }}
          />
        </label>
      )}
      <section
        className="modal-scroll recipient-picker__results"
        ref={scroll}
        onKeyDown={navigate}
        aria-label={text.recipients}
        tabIndex={-1}
      >
        {chats.length > 0 && (
          <>
            <h3 className="recipient-picker__section">
              {pages.term ? text.chats : text.recent}
            </h3>
            <ul className="recipient-picker__rows">
              {chats.map(({ channel, title, profile }) => {
                const person = profile && candidates.get(profile.id);
                const selecting = selected.size > 0;
                const disabled =
                  blocked || (selecting && (!person || !allowed(person.id)));
                const detail =
                  selecting && !person
                    ? text.clearSelection
                    : profile
                      ? "@" +
                        (profile.remoteUsername || profile.username) +
                        (isDeactivated(profile) ? " · " + text.deactivated : "")
                      : text.groupChat;
                return (
                  <li className="recipient-picker__chat" key={channel.id}>
                    {person ? (
                      <label htmlFor={`${statusId}-select-${person.id}`}>
                        {checkbox(person, true)}
                      </label>
                    ) : (
                      <span />
                    )}
                    <button
                      type="button"
                      className="recipient-picker__row"
                      disabled={disabled}
                      onClick={() => {
                        if (!selecting) close(channel);
                        else if (person) toggle(person);
                      }}
                    >
                      {profile ? (
                        avatar(profile, title)
                      ) : (
                        <DirectoryChannelIcon kind="group" size={22} />
                      )}
                      <span className="recipient-picker__person">
                        {title}
                        {profile?.id === userId ? " " + text.you : ""}
                        <small>{detail}</small>
                      </span>
                      {!selecting && <PaneActionIcon name="fold" />}
                    </button>
                  </li>
                );
              })}
            </ul>
            {people.size > 0 && (
              <h3 className="recipient-picker__section">{text.people}</h3>
            )}
          </>
        )}
        <ul className="recipient-picker__rows">
          {Array.from(people.values(), (person) => {
            const self = person.id === userId;
            const name = teammateName(person, format);
            return (
              <li key={person.id}>
                <label
                  className="recipient-picker__row"
                  htmlFor={`${statusId}-select-${person.id}`}
                >
                  {checkbox(person, false)}
                  {avatar(person, name)}
                  <span className="recipient-picker__person">
                    <CustomStatusName
                      person={person}
                      language={language}
                      descriptionId={`${statusId}-${person.id}`}
                    >
                      {name}
                      {self ? ` ${text.you}` : ""}
                    </CustomStatusName>
                    <small>
                      {self && selected.size && !selected.has(userId)
                        ? text.onlySelf
                        : `@${person.remoteUsername || person.username}`}
                    </small>
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
        {rosterStatus ? (
          <div className="recipient-picker__page recipient-picker__roster panel-state">
            <div id={rosterStatusId} role="status">
              <p>{rosterMessage}</p>
              {rosterStatus === "offline" && (
                <small>{text.regroup.offlineHint}</small>
              )}
            </div>
            {(rosterStatus === "incomplete" || retryingRoster) && (
              <PanelRetry
                ref={retryRoster}
                aria-disabled={retryingRoster || undefined}
                aria-busy={retryingRoster || undefined}
                onClick={() => {
                  if (!retryingRoster)
                    setRosterAttempt((attempt) => attempt + 1);
                }}
              >
                {retryingRoster ? text.regroup.retrying : text.retry}
              </PanelRetry>
            )}
          </div>
        ) : (
          (notice || pageAction) && (
            <div className="recipient-picker__page panel-state">
              {notice && <PanelState {...notice} />}
              {pageAction && (
                <PanelRetry
                  ref={retry}
                  aria-disabled={blocked || undefined}
                  onClick={(event) => {
                    if (blocked) return;
                    if (state.status !== "failed") {
                      const touch =
                        (Boolean(origin) || event.detail > 0) &&
                        window.matchMedia("(max-width: 740px)").matches;
                      (touch ? scroll.current : field.current)?.focus({
                        preventScroll: true,
                      });
                    }
                    pages.next();
                  }}
                >
                  {state.status === "failed" ? text.retry : text.more}
                </PanelRetry>
              )}
            </div>
          )
        )}
      </section>
      <span className="recipient-picker__announcement" role="status">
        {state.added ? text.added(state.added) : ""}
      </span>
      <footer className="recipient-picker__footer">
        <span
          id={statusId}
          hidden={!note}
          role={
            opening.kind === "missing" ||
            (opening.kind === "pick" && opening.problem)
              ? "alert"
              : "status"
          }
        >
          {note}
        </span>
        <button
          type="button"
          ref={primary}
          className="recipient-picker__primary"
          aria-disabled={!canSubmit && !rosterDenied}
          aria-busy={busy}
          aria-describedby={primaryDescription}
          onClick={() => void open()}
        >
          {rosterDenied
            ? text.close
            : sameGroup
              ? text.regroup.back
              : opening.kind === "missing"
                ? text.reopen
                : text.open}
        </button>
      </footer>
    </WindowDialog>
  );
}

type Copy = (typeof startConversationCopy)[EntryLanguage];
function selectionNotice(
  opening: ReturnType<typeof useRecipientConversationOpening>["opening"],
  count: number,
  self: boolean,
  text: Copy,
  empty: string,
) {
  switch (opening.kind) {
    case "creating":
      return text.creating;
    case "checking":
      return text.adding;
    case "missing":
      return text.refreshFailed;
    case "pick": {
      if (opening.problem) return opening.problem;
      if (self) return text.self;
      if (!count) return empty;
      if (count === 1) return text.direct;
      return count === 7 ? text.limit : text.group(count);
    }
  }
}

function readNotice(
  status: ReturnType<typeof useConversationRecipientPages>["state"]["status"],
  page: number,
  term: string,
  count: number,
  nextPage: number | null,
  text: Copy,
): Parameters<typeof PanelState>[0] | null {
  switch (status) {
    case "checking":
      return { variant: "pending", message: text.checking, role: "status" };
    case "loading":
      return {
        variant: "pending",
        message: page > 0 ? text.loadingMore : text.loading,
        role: "status",
      };
    case "offline":
      return {
        variant: "offline",
        title: text.offline,
        message: text.offlineHint,
        role: "status",
      };
    case "denied":
      return { variant: "error", title: text.denied, role: "alert" };
    case "failed":
      return {
        variant: "error",
        title: page > 0 ? undefined : text.loadFailed,
        message: page > 0 ? text.pageFailed : text.loadHint,
        role: "alert",
      };
    case "ready":
      return count || nextPage !== null
        ? null
        : {
            variant: "empty",
            title: term ? text.noMatch(term) : text.empty,
            message: term ? text.emptyHint : undefined,
            role: "status",
          };
  }
}
