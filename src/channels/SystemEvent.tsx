import {
  createContext,
  type Dispatch,
  Fragment,
  type SetStateAction,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { EntryLanguage } from "../entry/language.ts";
import type { LocalPost } from "../mattermost/local-history.ts";
import { channelKindIconPaths } from "./channel-kind-icon-paths.ts";
import { HideGuestTags } from "./display-preferences.ts";
import { useProfileTrigger } from "./ParticipantProfileDialog.tsx";
import { PublishedMentionProfiles } from "./PublishedMention.tsx";
import type { TimelineAuthor } from "./TimelinePost.tsx";
import "./system-event.css";

type Member = Extract<
  NonNullable<LocalPost["channelEvent"]>,
  { kind: "member" }
>;

export type GroupedMember = Member & { postId: string };

export type EventProfileGroup = { id: string; members?: ReadonlySet<string> };
export const EventProfileFocus = createContext<Dispatch<
  SetStateAction<EventProfileGroup | null>
> | null>(null);
export function useEventProfileFocus(
  id: string | undefined,
  members?: readonly GroupedMember[],
) {
  const hold = useContext(EventProfileFocus);
  const inside = useRef(false);
  return {
    onFocusCapture(event: React.FocusEvent<HTMLDivElement>) {
      if (
        !id ||
        !hold ||
        !(event.target instanceof Element) ||
        !event.target.closest('button[aria-haspopup="dialog"], dialog')
      )
        return;
      inside.current = true;
      hold((current) =>
        current?.id === id
          ? current
          : {
              id,
              members:
                members && new Set(members.map((member) => member.postId)),
            },
      );
    },
    onBlurCapture() {
      if (!inside.current || !hold || !id) return;
      inside.current = false;
      // Focus goes through the portal when the profile opens, and back to the name on close.
      queueMicrotask(() => {
        if (!inside.current)
          hold((current) => (current?.id === id ? null : current));
      });
    },
  };
}

export function EventIcon({ type }: { type: string }) {
  const path =
    type === "system_displayname_change" ||
    type === "system_header_change" ||
    type === "system_purpose_change"
      ? "M4 20h4l10.5-10.5a2.83 2.83 0 1 0-4-4L4 16v4 M13.5 6.5l4 4"
      : /_(join|leave|add|remove)_/.test(type)
        ? channelKindIconPaths.group
        : "M3 12a9 9 0 1 0 18 0 9 9 0 0 0-18 0 M12 8h.01 M11 12h1v4h1";
  return (
    <svg
      className="system-event__icon"
      aria-hidden="true"
      width="17"
      height="17"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={path} />
    </svg>
  );
}

function Person({
  id,
  handle,
  author,
  locale,
  you,
}: {
  id: string;
  handle: string;
  author: TimelineAuthor;
  locale: EntryLanguage;
  you?: boolean;
}) {
  const scope = useContext(PublishedMentionProfiles);
  const person = author(id);
  const label =
    you && scope?.userId === id
      ? locale === "ru"
        ? "вы"
        : "you"
      : person?.name ||
        (handle && "@" + handle) ||
        (locale === "ru" ? "участник" : "member");
  const { open, card } = useProfileTrigger(person?.profile?.id, scope, locale);
  return open ? (
    <>
      <button
        type="button"
        className="system-event__link"
        aria-haspopup="dialog"
        onClick={(e) => open(e.currentTarget)}
      >
        <bdi>{label}</bdi>
      </button>
      {card}
    </>
  ) : (
    <bdi>{label}</bdi>
  );
}

export function SystemEventText({
  post,
  author,
  locale,
  members,
}: {
  post: LocalPost;
  author: TimelineAuthor;
  locale: EntryLanguage;
  members?: readonly GroupedMember[];
}) {
  const [expanded, setExpanded] = useState(false);
  const revealed = useRef<HTMLSpanElement>(null);
  const keyboardOpening = useRef(false);
  useLayoutEffect(() => {
    const names = revealed.current;
    if (expanded && keyboardOpening.current && names)
      (names.querySelector("button") ?? names).focus();
    keyboardOpening.current = false;
  }, [expanded]);
  const self = useContext(PublishedMentionProfiles)?.userId;
  const hideGuests = useContext(HideGuestTags);
  const data = post.channelEvent;
  if (!data) return null;
  const ru = locale === "ru";
  const actor = (
    <Person
      id={post.userId}
      handle={data.actorName}
      author={author}
      locale={locale}
    />
  );
  if (data.kind === "rename")
    return (
      <>
        {ru ? "Название канала: " : "Channel renamed: "}«
        <bdi>{data.before}</bdi>» → «<bdi>{data.after}</bdi>» · {actor}
      </>
    );
  const member = (entry: Member, you = false) => (
    <Person
      id={entry.memberId}
      handle={entry.memberName}
      author={author}
      locale={locale}
      you={you}
    />
  );
  switch (post.type) {
    case "system_join_channel":
    case "system_guest_join_channel": {
      const guest = !hideGuests && post.type === "system_guest_join_channel";
      return (
        <>
          {member(data)}{" "}
          {ru
            ? guest
              ? "теперь в канале как гость."
              : "теперь в канале."
            : guest
              ? "joined the channel as a guest."
              : "joined the channel."}
        </>
      );
    }
    case "system_leave_channel":
      return ru ? (
        <>Выход из канала · {member(data)}</>
      ) : (
        <>{member(data)} left the channel.</>
      );
    case "system_remove_from_channel":
      return ru ? (
        <>Исключение из канала · {member(data)}</>
      ) : (
        <>{member(data)} was removed from the channel.</>
      );
  }
  const first = members?.find((p) => p.memberId === self) ?? data;
  const others = members?.filter((p) => p.memberId !== first.memberId) ?? [];
  const guest = !hideGuests && post.type === "system_add_guest_to_chan";
  const toggle = others.length > 0 && (
    <button
      type="button"
      className="system-event__link"
      aria-expanded={expanded}
      onClick={(event) => {
        keyboardOpening.current = !expanded && event.detail === 0;
        setExpanded(!expanded);
      }}
    >
      {expanded
        ? ru
          ? "Свернуть"
          : "Show less"
        : ru
          ? `и ещё ${others.length}`
          : `and ${others.length} others`}
    </button>
  );
  const destination = guest
    ? others.length
      ? " to the channel as guests."
      : " to the channel as a guest."
    : " to the channel.";
  return (
    <>
      {ru ? guest ? "Гости канала: " : "Теперь в канале " : <>{actor} added </>}
      {member(first, true)}
      {expanded && (
        <span ref={revealed} tabIndex={-1}>
          {others.map((p, index) => (
            <Fragment key={p.memberId}>
              {!ru && index === others.length - 1 ? ", and " : ", "}
              {member(p, true)}
            </Fragment>
          ))}
        </span>
      )}
      {!ru && expanded && destination}
      {toggle && <> {toggle}</>}
      {ru ? <> · Инициатор — {actor}</> : !expanded && destination}
    </>
  );
}
