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
    check: "Check",
    checking: "Checking the conversation…",
    unconfirmed: "Couldn’t confirm that the conversation was created.",
    checkFailed: "Couldn’t check whether the conversation was created.",
    noConversation: "The conversation isn’t in the updated list.",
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
    check: "Проверить",
    checking: "Проверяем беседу…",
    unconfirmed: "Не удалось подтвердить создание беседы",
    checkFailed: "Не удалось проверить, появилась ли беседа",
    noConversation: "Беседы пока нет в обновлённом списке",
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
  const retryButton = useRef<HTMLButtonElement>(null);
  const focusAfterRead = useRef<"heading" | "message">(undefined);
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
        const next = observation.getSnapshot();
        const focused = document.activeElement;
        if (
          profileUnavailable(next) &&
          (actionButton.current === focused || retryButton.current === focused)
        )
          focusAfterRead.current = "heading";
        else if (next.status === "ready" && retryButton.current === focused)
          focusAfterRead.current = "message";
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
    const next = focusAfterRead.current;
    if (
      (next === "heading" && !unavailable) ||
      (next === "message" && profile.status !== "ready")
    )
      return;
    focusAfterRead.current = undefined;
    if (!next) return;
    const heading = body.current?.querySelector("h3");
    if (heading) heading.tabIndex = -1;
    const target =
      next === "message" ? (actionButton.current ?? heading) : heading;
    target?.focus({ preventScroll: true });
  }, [profile.status, unavailable]);
  const [retrying, setRetrying] = useState(false);
  async function retryProfile() {
    if (retrying || !online || !observation) return;
    setRetrying(true);
    try {
      await observation.retry(true);
    } finally {
      setRetrying(false);
    }
  }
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
    checkUnconfirmedDirect: true,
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
  const unconfirmed =
    (opening.kind === "missing" || opening.kind === "checking") &&
    "recipientId" in opening.target;
  const action = unconfirmed
    ? text.check
    : opening.kind === "missing"
      ? recipientText.reopen
      : text.message;
  const progress = {
    creating: recipientText.creating,
    checking: unconfirmed ? text.checking : recipientText.adding,
    missing:
      unconfirmed && opening.kind === "missing"
        ? opening.outcome === "absent"
          ? text.noConversation
          : opening.outcome === "unavailable"
            ? text.checkFailed
            : text.unconfirmed
        : recipientText.refreshFailed,
    pick: opening.kind === "pick" ? opening.problem : undefined,
  }[opening.kind];
  return (
    <div className="reaction-profile-body" ref={body}>
      <ProfileCardIdentity
        name={name}
        profile={person ?? undefined}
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
          {(failed || retrying) && (
            <button
              type="button"
              ref={retryButton}
              className="reaction-profile-retry"
              aria-disabled={retrying || !online || undefined}
              aria-busy={retrying || undefined}
              onClick={() => void retryProfile()}
            >
              {text.retry}
            </button>
          )}
        </>
      )}
    </div>
  );
}
