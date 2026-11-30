import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { EntryLanguage } from "../entry/language.ts";
import { teammateName } from "../mattermost/channel-profiles.ts";
import { ProfileCardIdentity } from "./ProfileCard.tsx";
import { startConversationCopy } from "./start-conversation-copy.ts";
import type { ReactionProfileDestination } from "./use-published-reactions.ts";
import { useRecipientConversationOpening } from "./use-recipient-conversation-opening.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { observeVisiblePerson } from "./visible-person-observation.ts";

const copy = {
  en: {
    offline: "You’re offline",
    offlineHint: "The profile will load when you reconnect",
    unavailable: "Profile unavailable",
    pending: "Loading profile…",
    refreshing: "Updating…",
    failed: "Couldn’t load the profile",
    retry: "Retry",
    message: "Send message",
  },
  ru: {
    offline: "Нет связи",
    offlineHint: "Профиль загрузится, когда связь вернётся",
    unavailable: "Профиль недоступен",
    pending: "Загружаем профиль…",
    refreshing: "Обновляем…",
    failed: "Не удалось загрузить профиль",
    retry: "Повторить",
    message: "Написать сообщение",
  },
};
const loading = { status: "loading", value: null } as const;
const readLoading = () => loading;
type Observation = ReturnType<typeof observeVisiblePerson>;

function profileUnavailable(profile: ReturnType<Observation["getSnapshot"]>) {
  return (
    profile.status === "forbidden" ||
    profile.status === "closed" ||
    profile.status === "unauthorized" ||
    profile.status === "session" ||
    Boolean(profile.value?.deleteAt)
  );
}

export function ReactionParticipantProfile({
  account,
  userId,
  language,
  id,
  online,
  destination,
  dismiss,
  revoke,
}: {
  account: WorkspaceConnection;
  userId: string;
  language: EntryLanguage;
  id: string;
  online: boolean;
  destination: ReactionProfileDestination;
  dismiss: () => void;
  revoke: () => void;
}) {
  const text = copy[language];
  const recipientText = startConversationCopy[language];
  const body = useRef<HTMLDivElement>(null);
  const actionButton = useRef<HTMLButtonElement>(null);
  const focusUnavailable = useRef(false);
  const [observation, setObservation] = useState<Observation>();
  const onlineAtOpen = useEffectEvent(() => online);
  useLayoutEffect(() => {
    const source = new AbortController();
    setObservation(
      observeVisiblePerson(account, id, source.signal, onlineAtOpen()),
    );
    return () => source.abort();
  }, [account, id]);
  const subscribe = useCallback(
    (notify: () => void) =>
      observation?.subscribe(() => {
        focusUnavailable.current =
          profileUnavailable(observation.getSnapshot()) &&
          actionButton.current === document.activeElement;
        notify();
      }) ?? (() => {}),
    [observation],
  );
  const profile = useSyncExternalStore(
    subscribe,
    observation?.getSnapshot ?? readLoading,
  );
  const close = useEffectEvent(revoke);
  useLayoutEffect(() => {
    if (profile.status === "closed") close();
  }, [profile.status]);
  useEffect(() => {
    if (online && profile.status === "offline") void observation?.retry(true);
  }, [observation, online, profile.status]);

  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (profile.status !== "refreshing") return;
    const timer = window.setTimeout(() => setSlow(true), 1000);
    return () => window.clearTimeout(timer);
  }, [profile.status]);

  const person = profile.value;
  const unavailable = profileUnavailable(profile);
  useLayoutEffect(() => {
    if (!unavailable || !focusUnavailable.current) return;
    const heading = body.current?.querySelector("h3");
    if (heading) {
      heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
    }
  }, [unavailable]);
  const failed = profile.status === "storage" || profile.status === "network";
  const name =
    person && !unavailable
      ? teammateName(person, destination.format)
      : undefined;
  const heading =
    name ??
    (unavailable
      ? text.unavailable
      : !online
        ? text.offline
        : failed
          ? text.failed
          : text.pending);
  const note =
    !name && !unavailable && !online
      ? text.offlineHint
      : name && slow && profile.status === "refreshing"
        ? text.refreshing
        : "";
  const recipient = useRecipientConversationOpening({
    account,
    userId,
    language,
    directory: destination.directory,
    refresh: destination.refresh,
    sessionIssue: destination.sessionIssue,
    choose(room) {
      dismiss();
      destination.choose(room, null);
    },
  });
  const { opening, stop } = recipient;
  useLayoutEffect(() => {
    if (unavailable) stop();
  }, [unavailable, stop]);
  const busy = opening.kind === "creating" || opening.kind === "checking";
  const actionable = Boolean(name && online && !busy);
  const action =
    opening.kind === "missing" ? recipientText.reopen : text.message;
  const progress = {
    creating: recipientText.creating,
    checking: recipientText.adding,
    missing: recipientText.refreshFailed,
    pick: opening.kind === "pick" ? opening.problem : undefined,
  }[opening.kind];
  return (
    <div className="reaction-profile-body" ref={body}>
      <ProfileCardIdentity
        name={name}
        title={heading}
        username={name ? person?.username : undefined}
        note={note}
      />
      {!unavailable && (
        <>
          <button
            type="button"
            ref={actionButton}
            className="reaction-profile-message"
            aria-disabled={!actionable || undefined}
            aria-busy={busy || undefined}
            onClick={() => {
              if (actionable) void recipient.open([id]);
            }}
          >
            {action}
          </button>
          {progress && <p role="status">{progress}</p>}
          {failed && online && (
            <button
              type="button"
              className="reaction-profile-retry"
              onClick={() => void observation?.retry(true)}
            >
              {text.retry}
            </button>
          )}
        </>
      )}
    </div>
  );
}
