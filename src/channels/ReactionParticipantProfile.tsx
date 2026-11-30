import {
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import type { EntryLanguage } from "../entry/language.ts";
import { OwnProfileWindow } from "../entry/OwnProfileWindow.tsx";
import { ownProfileCopy } from "../entry/own-profile-copy.ts";
import type { ProfileValues } from "../entry/own-profile-edit.ts";
import { teammateName } from "../mattermost/channel-profiles.ts";
import { ProfileCard, ProfileCardSettings } from "./ProfileCard.tsx";
import { startConversationCopy } from "./start-conversation-copy.ts";
import { currentBadge, type OwnPresence } from "./use-own-presence.ts";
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
  const settings = useContext(ProfileCardSettings);
  const self = id === userId;
  const [editing, setEditing] = useState(false);
  const afterEditing = useRef(false);
  const recipientText = startConversationCopy[language];
  const body = useRef<HTMLDivElement>(null);
  const actionButton = useRef<HTMLButtonElement>(null);
  const retryButton = useRef<HTMLButtonElement>(null);
  const focusAfterRead = useRef<"heading" | "message">(undefined);
  const [observation, setObservation] = useState<Observation>();
  const [editResult, setEditResult] = useState<{
    observation: Observation;
    updateAt: number | null;
    values: ProfileValues;
  }>();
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

  const current = profile.value;
  const edited =
    self &&
    editResult &&
    editResult.observation === observation &&
    current &&
    (current.updateAt === null ||
      (editResult.updateAt !== null && current.updateAt <= editResult.updateAt))
      ? editResult.values
      : null;
  const person =
    current && edited
      ? {
          ...current,
          firstName: edited.firstName ?? current.firstName,
          lastName: edited.lastName ?? current.lastName,
          nickname: edited.nickname ?? current.nickname,
          position: edited.position ?? current.position,
        }
      : current;
  const denied = profileUnavailable(profile);
  const [unavailableVisit, setUnavailableVisit] = useState<Observation>();
  const unavailable =
    denied || (observation !== undefined && unavailableVisit === observation);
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
  const failed =
    !edited && (profile.status === "storage" || profile.status === "network");
  const name =
    person && !unavailable
      ? teammateName(person, destination.format)
      : undefined;
  const presence = useParticipantPresence(
    account.presence,
    name &&
      online &&
      settings.workspace?.policy.server.value?.userStatusesEnabled === true
      ? id
      : undefined,
    self,
    destination.sessionIssue,
  );
  useLayoutEffect(() => {
    if (editing || !afterEditing.current) return;
    afterEditing.current = false;
    actionButton.current?.focus({ preventScroll: true });
  }, [editing]);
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
      : name && !edited && slow && profile.status === "refreshing"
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
    if (!denied) return;
    stop();
    // This visit cannot use the opener after its authorization was withdrawn.
    if (observation) setUnavailableVisit(observation);
  }, [denied, observation, stop]);
  const busy = opening.kind === "creating" || opening.kind === "checking";
  const actionable = Boolean(
    name && (self ? settings.workspace : online && !busy),
  );
  const unconfirmed =
    (opening.kind === "missing" || opening.kind === "checking") &&
    "recipientId" in opening.target;
  const action = self
    ? ownProfileCopy[language].edit
    : unconfirmed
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
    <ProfileCard
      className="reaction-profile-body"
      body={body}
      name={name}
      profile={name ? (person ?? undefined) : undefined}
      title={heading}
      username={name ? person?.username : undefined}
      note={note}
      language={language}
      presence={presence}
      description={
        name && !self
          ? person?.isBot
            ? person.botDescription
            : person?.position
          : undefined
      }
      readerZone={settings.readerZone}
      timeZone={name && !self ? person?.timeZone : undefined}
    >
      {!unavailable && (
        <>
          <button
            type="button"
            ref={actionButton}
            className="reaction-profile-message"
            aria-disabled={!actionable || undefined}
            aria-busy={busy || undefined}
            onClick={() => {
              if (!actionable) return;
              if (self) setEditing(true);
              else void recipient.open([id]);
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
      {!unavailable &&
        editing &&
        person &&
        settings.workspace &&
        createPortal(
          <OwnProfileWindow
            workspace={settings.workspace}
            cached={person}
            language={language}
            editorOnly
            onSaved={({ updateAt, values }) => {
              if (observation)
                setEditResult({
                  observation,
                  updateAt: updateAt ?? current?.updateAt ?? null,
                  values,
                });
            }}
            back={() => {
              afterEditing.current = true;
              setEditing(false);
            }}
            close={dismiss}
          />,
          document.body,
        )}
    </ProfileCard>
  );
}

function useParticipantPresence(
  store: WorkspaceConnection["presence"],
  id: string | undefined,
  self: boolean,
  sessionIssue: ReactionProfileDestination["sessionIssue"],
) {
  const [result, setResult] = useState<{
    store: typeof store;
    id: string;
    value?: OwnPresence;
  }>();
  useEffect(() => {
    if (!id || !store || store.closed) return;
    return store.watch([id], (issue) => {
      const value = issue ? undefined : currentBadge(store.get(id));
      setResult({
        store,
        id,
        value: !self && value === "invisible" ? "offline" : value,
      });
      if (issue === "session" || issue === "unauthorized") sessionIssue(issue);
    });
  }, [store, id, self, sessionIssue]);
  return result && result.store === store && result.id === id
    ? result.value
    : undefined;
}
