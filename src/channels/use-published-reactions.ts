import {
  createContext,
  createRef,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { Reaction } from "../../vendor/mattermost/index.js";
import type { EntryLanguage } from "../entry/language.ts";
import type { RecentEmoji } from "../mattermost/account-recent-emoji.ts";
import {
  type ChannelProfile,
  type NameFormat,
  teammateName,
} from "../mattermost/channel-profiles.ts";
import type { ReactionPublication } from "../mattermost/live-post-reactions.ts";
import type { LocalPost } from "../mattermost/local-history.ts";
import { isMattermostId } from "../mattermost/model-fields.ts";
import type { TeamSidebar } from "../mattermost/team-sidebar.ts";
import { visibleProfileBatches } from "../mattermost/visible-profiles.ts";
import { composerEmojiHistory } from "./composer-emoji-history.ts";
import type { PostReactionAccess } from "./post-reaction-actions.ts";
import { postValues } from "./post-values.ts";
import {
  checkSelectedReaction,
  submitSelectedPostReaction,
} from "./submit-selected-post-reaction.ts";
import { useCommittedCallback } from "./use-committed-callback.ts";
import type { PostSurface } from "./use-own-published-post.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { authorsFor, prepareSavedAuthors } from "./warm-author-profiles.ts";
import { type WorkspaceRead, workspaceFailure } from "./workspace-data.ts";

type Result = Awaited<ReturnType<typeof submitSelectedPostReaction>>;
type Unconfirmed = Extract<Result, { kind: "unconfirmed" }>;
type Post = Pick<
  LocalPost,
  "id" | "channelId" | "rootId" | "type" | "reactions" | "reactionObservation"
>;
type Source = {
  post: Post;
  surface: PostSurface;
  anchor: HTMLElement;
};

export type ReactionProfileDestination = {
  format: NameFormat;
  directory: WorkspaceRead<TeamSidebar>;
  refresh: () => void;
  choose: (
    room: TeamSidebar["data"]["channels"][number],
    origin: HTMLElement | null,
  ) => void;
  sessionIssue: (issue: "session" | "unauthorized") => void;
};

type CheckOperation = {
  kind: "unconfirmed" | "acknowledged";
  surface: PostSurface;
  receipt: Pick<Unconfirmed, "action" | "emojiName" | "target" | "check">;
  reading?: boolean;
  covered?: boolean;
  failed?: "network" | "forbidden";
};
type Operation =
  | { kind: "pending" }
  | (CheckOperation & { kind: "unconfirmed" });

type BadgeChange = {
  name: string;
  channelId: string;
  action: "add" | "remove";
};
type PendingBadge = BadgeChange & {
  phase: "queued" | "sending";
  revoked?: boolean;
  run(): Promise<void>;
};
type AcknowledgedBadge = Pick<BadgeChange, "name" | "channelId"> & {
  acknowledgedAt: number;
  previousObservation?: string;
  recovery?: CheckOperation;
} & ({ action: "add"; reaction: Reaction } | { action: "remove" });
type BadgeIntent = PendingBadge | AcknowledgedBadge;
type BadgeActivity = {
  pending?: PendingBadge;
  acknowledged?: AcknowledgedBadge;
};

function permitsBadge(
  access: PostReactionAccess | undefined,
  action: BadgeIntent["action"],
): access is PostReactionAccess {
  return Boolean(access && !access.archived && access[action] === "allowed");
}

function deniesBadge(
  access: PostReactionAccess | undefined,
  action: BadgeIntent["action"],
) {
  return access?.archived || access?.[action] === "denied";
}

type Overlay = (Source & { key: object }) &
  (
    | {
        kind: "palette";
        keyboard: boolean;
        issue?: string;
        waiting?: boolean;
      }
    | { kind: "participants"; name?: string }
  );

type ReactionConnectivity = { account: WorkspaceConnection; online: boolean };
type ParticipantRead = {
  pending: Promise<ReactionConnectivity>;
  channels: Set<string>;
};

type VisibleBadge = {
  pending?: Pick<PendingBadge, "action" | "revoked">;
  acknowledged?: AcknowledgedBadge;
};

export type ReactionWrite = {
  operation?: Operation;
  badges?: ReadonlyMap<string, VisibleBadge>;
};

type Owner = {
  writes: ReturnType<typeof postValues<ReactionWrite>>;
  confirmations: Map<string, () => void>;
  account: WorkspaceConnection;
  lifetime: AbortController;
  operations: Map<string, Operation>;
  badges: Map<string, Map<string, BadgeActivity>>;
  names: Map<string, Promise<string | undefined>>;
  participantReads: Map<string, ParticipantRead>;
};

// The command queue keeps intent identity while recovery and permission
// checks evolve. Publish a fresh snapshot even for these in-place changes.
function publishWrite(active: Owner, postId: string) {
  const operation = active.operations.get(postId);
  const activities = active.badges.get(postId);
  if (!operation && !activities) {
    active.writes.set(postId, null);
    return;
  }
  const badges = activities && new Map<string, VisibleBadge>();
  if (activities && badges) {
    for (const [name, { pending, acknowledged }] of activities) {
      const recovery = acknowledged?.recovery;
      badges.set(name, {
        pending: pending && {
          action: pending.action,
          revoked: pending.revoked,
        },
        acknowledged: acknowledged && {
          ...acknowledged,
          recovery: recovery && { ...recovery },
        },
      });
    }
  }
  active.writes.set(postId, { operation, badges });
}

function setBadge(
  active: Owner,
  postId: string,
  name: string,
  activity: BadgeActivity,
) {
  if (active.lifetime.signal.aborted) return;
  const next = new Map(active.badges.get(postId));
  const previous = next.get(name)?.acknowledged;
  if (activity.pending || activity.acknowledged) next.set(name, activity);
  else next.delete(name);
  if (next.size) active.badges.set(postId, next);
  else active.badges.delete(postId);
  publishWrite(active, postId);
  if (previous?.channelId !== activity.acknowledged?.channelId)
    watchConfirmations(active);
}

function removeIntent(active: Owner, postId: string, intent: BadgeIntent) {
  const activity = active.badges.get(postId)?.get(intent.name);
  if (activity?.pending === intent)
    setBadge(active, postId, intent.name, {
      acknowledged: activity.acknowledged,
    });
  else if (activity?.acknowledged === intent)
    setBadge(active, postId, intent.name, { pending: activity.pending });
}

function acceptReactions(
  active: Owner,
  reaction: ReactionPublication,
  startedAt: number,
) {
  if (active.lifetime.signal.aborted) return;
  const observation = BigInt(reaction.observation);
  for (const { acknowledged } of active.badges.get(reaction.postId)?.values() ??
    []) {
    if (
      !acknowledged ||
      acknowledged.channelId !== reaction.channelId ||
      startedAt <= acknowledged.acknowledgedAt ||
      observation <= BigInt(acknowledged.previousObservation ?? "0")
    )
      continue;
    if (acknowledged.recovery?.reading) acknowledged.recovery.covered = true;
    else removeIntent(active, reaction.postId, acknowledged);
  }
}

// Follow outstanding acknowledgements even if all rows in that channel
// unmount. Subscription changes do not affect the workspace or its dialogs.
function watchConfirmations(active: Owner) {
  const channels = new Set<string>();
  for (const activities of active.badges.values())
    for (const { acknowledged } of activities.values())
      if (acknowledged) channels.add(acknowledged.channelId);
  for (const [id, unsubscribe] of active.confirmations) {
    if (channels.has(id)) continue;
    unsubscribe();
    active.confirmations.delete(id);
  }
  for (const id of channels) {
    if (active.confirmations.has(id)) continue;
    active.confirmations.set(
      id,
      active.account.subscribeToChannelHistory(
        id,
        (_source, _posts, _order, signedReadStartedAt, reaction) => {
          if (reaction && signedReadStartedAt !== undefined)
            acceptReactions(active, reaction, signedReadStartedAt);
        },
      ),
    );
  }
}

export const publishedReactionText = {
  en: {
    add: "Add reaction",
    remove: "Remove reaction",
    more: "Other emoji",
    check: "Check",
    participants: "Reaction participants",
    view: "Reaction participants",
    emojiTabs: "Reaction emoji",
    unknownProfiles: "Profiles haven’t been downloaded to this device.",
    unavailableProfile: "Profile unavailable",
    onPostCount: (count: number) => `On message · ${count}`,
    yourReaction: "Yours",
    newReactionBlocked: "New · limit reached",
    reachedLimit: (count: number, limit: number | bigint) => ({
      title: "You can’t add a new emoji here.",
      detail: `This message already has ${count} different emoji. The server limit is ${limit}. You can still join an existing reaction.`,
    }),
    offline: "Offline. The reaction won’t change.",
    permission: "You can’t change this reaction here.",
    checkingPermission: "Reaction permission hasn’t been confirmed.",
    limit: "This message has reached the reaction limit.",
    limitUnknown: "The reaction limit hasn’t been confirmed.",
    unavailable: "This emoji is unavailable.",
    alreadyAdded: "You have already added this reaction.",
    notAdded: "Your reaction is no longer on the message.",
    busy: "A reaction is already being changed.",
    refused: (action: "add" | "remove", denied: boolean) =>
      (action === "add"
        ? "Reaction wasn’t added: "
        : "Reaction wasn’t removed: ") +
      (denied ? "permission denied." : "the server refused the request."),
    failed: "Couldn’t load reactions. Check your connection.",
    pending: "Adding reaction…",
    uncertain: (action: "add" | "remove", name: string) =>
      `Couldn’t confirm whether :${name}: was ${action === "add" ? "added" : "removed"}`,
    savedWithoutList: "Reaction saved, but the list didn’t refresh.",
    checking: "Checking reactions…",
    checkFailed: "Couldn’t check. The reaction is still unconfirmed.",
    savedCheckFailed: "Couldn’t check: no connection.",
    checkRefused: "The server refused to check the reaction.",
    found: "Reaction confirmed.",
    missing: "The requested reaction change isn’t present.",
    profile: "Profile",
    back: "Back",
    close: "Close",
    you: "You",
    others: (count: number) => `${count} more`,
    participantCount: (count: number) => `Participants: ${count}`,
    andOthers: (count: number) => `and ${count} more`,
    reaction: (name: string, count: number, people: string) =>
      `Reaction ${name}, ${count}${people ? `: ${people}` : ""}`,
  },
  ru: {
    add: "Добавить реакцию",
    remove: "Снять реакцию",
    more: "Другие",
    check: "Проверить",
    participants: "Реакции",
    view: "Посмотреть реакции",
    emojiTabs: "Эмодзи реакций",
    unknownProfiles: "Профили не загружены на устройство",
    unavailableProfile: "Профиль недоступен",
    onPostCount: (count: number) => `на сообщении · ${count}`,
    yourReaction: "ваша",
    newReactionBlocked: "новое — не встанет",
    reachedLimit: (count: number, limit: number | bigint) => ({
      title: "Новые эмодзи сюда не встанут.",
      detail: `На сообщении уже ${count} ${new Intl.PluralRules("ru").select(count) === "one" ? "разное" : "разных"} эмодзи, предел сервера — ${limit}. Поддержать можно поставленные.`,
    }),
    offline: "Без сети реакция не изменится",
    permission: "Здесь нельзя изменить эту реакцию",
    checkingPermission: "Право на реакцию ещё не подтверждено",
    limit: "Достигнут предел реакций на сообщение",
    limitUnknown: "Предел реакций ещё не подтверждён",
    unavailable: "Эмодзи недоступен",
    alreadyAdded: "Ваша реакция уже стоит",
    notAdded: "Вашей реакции уже нет",
    busy: "Реакция уже меняется",
    refused: (action: "add" | "remove", denied: boolean) =>
      (action === "add" ? "Реакцию не поставили: " : "Реакцию не сняли: ") +
      (denied ? "нет права." : "сервер отказал."),
    failed: "Не удалось прочитать реакции. Проверьте связь",
    pending: "Ставим реакцию…",
    uncertain: (action: "add" | "remove", name: string) =>
      `Неизвестно, ${action === "add" ? "поставлена" : "снята"} ли :${name}:`,
    savedWithoutList: "Реакция сохранена, список не обновился",
    checking: "Проверяем реакции…",
    checkFailed: "Не проверили: нет связи",
    savedCheckFailed: "Не проверили: нет связи",
    checkRefused: "Не проверили: сервер отказал",
    found: "Состояние реакции подтверждено",
    missing: "Запрошенное изменение реакции не найдено",
    profile: "Профиль",
    back: "Назад",
    close: "Закрыть",
    you: "Вы",
    others: (count: number) => `ещё ${count}`,
    participantCount: (count: number) => `Участников: ${count}`,
    andOthers: (count: number) => `и ещё ${count}`,
    reaction: (name: string, count: number, people: string) =>
      `Реакция ${name}, ${count}${people ? `: ${people}` : ""}`,
  },
};

export const PublishedReactions = createContext<ReturnType<
  typeof usePublishedReactions
> | null>(null);

export const TimelineReactions = createContext<
  ReturnType<typeof usePublishedReactions>["timeline"] | null
>(null);

export const ReactionDisplay = createContext<
  ReturnType<typeof usePublishedReactions>["display"] | null
>(null);

export const ReactionRecovery = createContext<
  ReturnType<typeof usePublishedReactions>["recovery"] | null
>(null);

type AliasProfiles = Readonly<Record<string, ChannelProfile>>;

// Only username lookups can supply people missing from the account ID store.
// Publish committed aliases without invalidating unrelated badges or toolbars.
function reactionAliases(lifetime: AbortSignal) {
  let profiles: AliasProfiles | undefined;
  const listeners = new Set<() => void>();
  return {
    publish(next: AliasProfiles | undefined) {
      if (lifetime.aborted || profiles === next) return;
      profiles = next;
      for (const notify of listeners) notify();
    },
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => {
        listeners.delete(notify);
      };
    },
    select(ids: readonly string[], labelFormat?: NameFormat) {
      let seen: AliasProfiles | undefined;
      let selected = new Map<string, ChannelProfile>();
      return () => {
        if (seen !== profiles) {
          seen = profiles;
          const changed = ids.some((id) => {
            const previous = selected.get(id);
            const next = profiles?.[id];
            if (previous === next) return false;
            // A saved lookup returns fresh objects. Badges show names only,
            // while the open roster also needs avatars and profile metadata.
            if (!labelFormat || !previous || !next) return true;
            return (
              teammateName(previous, labelFormat) !==
              teammateName(next, labelFormat)
            );
          });
          if (changed) {
            selected = new Map();
            for (const id of ids) {
              const profile = profiles?.[id];
              if (profile) selected.set(id, profile);
            }
          }
        }
        return selected;
      };
    },
  };
}

function accessForChannel<T extends { channelId: string }>(
  channel: T | undefined,
  inbox: T | undefined,
) {
  return (id: string) =>
    channel?.channelId === id
      ? channel
      : inbox?.channelId === id
        ? inbox
        : undefined;
}

// Display only. Commands still check live access at dispatch.
function useTimelineAccess(
  channelId: string | undefined,
  getAccess: (id: string) => PostReactionAccess | undefined,
) {
  const access = channelId ? getAccess(channelId) : undefined;
  const { archived = true, add = "unknown", remove = "unknown" } = access ?? {};
  const permissions = useMemo(
    () => (channelId ? { channelId, archived, add, remove } : undefined),
    [channelId, archived, add, remove],
  );
  const online = access?.online;
  const uniqueLimit = access?.uniqueLimit;
  const dialogAccess = useMemo(
    () =>
      permissions && online !== undefined
        ? { ...permissions, online, uniqueLimit }
        : undefined,
    [permissions, online, uniqueLimit],
  );
  return [permissions, online === true, dialogAccess] as const;
}

export function usePublishedReactions({
  account,
  online,
  userId,
  language,
  route,
  threadRootId,
  preferThread,
  channelId,
  inboxChannelId,
  getAccess,
  aliasProfiles,
  profileDestination,
  sessionIssue,
}: {
  account: WorkspaceConnection;
  online: boolean;
  userId: string;
  language: EntryLanguage;
  route: string;
  threadRootId?: string;
  preferThread: boolean;
  channelId: string | undefined;
  inboxChannelId: string | undefined;
  getAccess(channelId: string): PostReactionAccess | undefined;
  aliasProfiles?: AliasProfiles;
  profileDestination: Omit<ReactionProfileDestination, "sessionIssue">;
  sessionIssue(issue: "session" | "unauthorized"): void;
}) {
  const presentation = useMemo(
    () => ({
      route,
      account,
      feedback: createRef<(message: string) => void>(),
    }),
    [route, account],
  );
  const current = useRef<typeof presentation | null>(null);
  const owner = useRef<Owner | null>(null);
  const accessFor = useRef(getAccess);
  const connectivity = useMemo(() => ({ account, online }), [account, online]);
  const connectivityFor = useRef(connectivity);
  const session = useMemo(
    () => ({ account, writes: postValues<ReactionWrite>() }),
    [account],
  );
  const [overlay, setOverlay] = useState<
    (Overlay & { presentation: typeof presentation }) | null
  >(null);
  const text = publishedReactionText[language];

  useLayoutEffect(() => {
    accessFor.current = getAccess;
    connectivityFor.current = connectivity;
  }, [getAccess, connectivity]);
  useLayoutEffect(() => {
    current.current = presentation;
    return () => {
      current.current = null;
    };
  }, [presentation]);
  useLayoutEffect(() => {
    const active = owner.current;
    if (active?.account !== account) return;
    for (const [postId, activities] of active.badges) {
      for (const { pending, acknowledged } of activities.values()) {
        if (pending) {
          const access = getAccess(pending.channelId);
          if (
            pending.phase === "queued" &&
            !permitsBadge(access, pending.action)
          )
            removeIntent(active, postId, pending);
          else if (deniesBadge(access, pending.action) && !pending.revoked) {
            pending.revoked = true;
            publishWrite(active, postId);
          }
        }
        if (
          acknowledged &&
          deniesBadge(getAccess(acknowledged.channelId), acknowledged.action)
        )
          removeIntent(active, postId, acknowledged);
      }
    }
    for (const [postId, operation] of active.operations) {
      if (operation.kind === "pending") continue;
      const { target, action } = operation.receipt;
      if (deniesBadge(getAccess(target.channelId), action)) {
        active.operations.delete(postId);
        publishWrite(active, postId);
      }
    }
  }, [account, getAccess]);
  useLayoutEffect(() => {
    const active = {
      ...session,
      confirmations: new Map<string, () => void>(),
      lifetime: new AbortController(),
      operations: new Map<string, Operation>(),
      badges: new Map<string, Map<string, BadgeActivity>>(),
      names: new Map<string, Promise<string | undefined>>(),
      participantReads: new Map<string, ParticipantRead>(),
    };
    owner.current = active;
    const stop = () => {
      active.lifetime.abort();
      for (const unsubscribe of active.confirmations.values()) unsubscribe();
      active.confirmations.clear();
    };
    const retire = () => {
      stop();
      active.operations.clear();
      active.badges.clear();
      active.writes.clear();
      setOverlay(null);
    };
    if (account.lifetime.aborted) retire();
    else account.lifetime.addEventListener("abort", retire, { once: true });
    void composerEmojiHistory(account).refresh();
    return () => {
      account.lifetime.removeEventListener("abort", retire);
      owner.current = null;
      stop();
    };
  }, [account, session]);

  const isCurrent = useCallback(
    (anchor?: HTMLElement) =>
      current.current === presentation && (!anchor || anchor.isConnected),
    [presentation],
  );
  function owns(active: Owner) {
    return owner.current === active && !active.lifetime.signal.aborted;
  }
  function setOperation(active: Owner, postId: string, operation?: Operation) {
    if (!owns(active)) return;
    if (operation) active.operations.set(postId, operation);
    else active.operations.delete(postId);
    publishWrite(active, postId);
  }
  function dispatchBadge(active: Owner, postId: string) {
    if (!owns(active) || active.operations.has(postId)) return;
    for (const { pending: intent } of active.badges.get(postId)?.values() ??
      []) {
      if (intent?.phase !== "queued") continue;
      if (!permitsBadge(accessFor.current(intent.channelId), intent.action)) {
        removeIntent(active, postId, intent);
        continue;
      }
      intent.phase = "sending";
      void intent.run().finally(() => {
        removeIntent(active, postId, intent);
        dispatchBadge(active, postId);
      });
      return;
    }
  }
  function submitBadge(
    source: Source,
    name: string,
    action: BadgeIntent["action"],
  ) {
    const active = owner.current;
    const { post, anchor } = source;
    if (
      !active ||
      active.account !== account ||
      !owns(active) ||
      !isCurrent(anchor) ||
      (active.operations.has(post.id) &&
        active.operations.get(post.id)?.kind !== "pending")
    )
      return;
    const access = accessFor.current(post.channelId);
    if (!permitsBadge(access, action)) return;
    if (!access.online) {
      say(text.offline);
      return;
    }
    const activity = active.badges.get(post.id)?.get(name);
    if (activity?.pending) return;
    const intent: PendingBadge = {
      name,
      channelId: post.channelId,
      action,
      phase: "queued",
      run: () => submit(source, name, undefined, action, intent),
    };
    setBadge(active, post.id, name, { ...activity, pending: intent });
    dispatchBadge(active, post.id);
  }
  function say(message: string) {
    if (isCurrent()) presentation.feedback.current?.(message);
  }
  const open = useCommittedCallback(
    (
      source:
        | Omit<Overlay & { kind: "palette" }, "key">
        | Omit<Overlay & { kind: "participants" }, "key">,
    ) => {
      if (!isCurrent(source.anchor)) return;
      if (
        source.kind === "palette" &&
        owner.current?.operations.has(source.post.id)
      )
        return;
      setOverlay({ ...source, key: {}, presentation });
    },
  );
  const dismiss = useCallback((key: object) => {
    setOverlay((previous) => (previous?.key === key ? null : previous));
  }, []);
  function updatePalette(
    key: object,
    details: { issue?: string; waiting?: boolean },
  ) {
    setOverlay((previous) =>
      previous?.key === key && previous.kind === "palette"
        ? { ...previous, ...details }
        : previous,
    );
  }
  function readFailure(error: unknown) {
    const reason = workspaceFailure(error, "network");
    if (reason === "session" || reason === "unauthorized") {
      sessionIssue(reason);
    }
    return reason;
  }

  async function submit(
    source: Source,
    emoji: RecentEmoji | string,
    palette?: object,
    action: "add" | "remove" | "toggle" = "toggle",
    badge?: PendingBadge,
  ) {
    const active = owner.current;
    const { post, anchor } = source;
    if (
      !active ||
      active.account !== account ||
      !owns(active) ||
      (!badge && !isCurrent(anchor)) ||
      active.operations.has(post.id)
    )
      return;
    const access = accessFor.current(post.channelId);
    if (!access) return;
    if (!access.online) {
      say(text.offline);
      return;
    }
    const pending = { kind: "pending" } as const;
    setOperation(active, post.id, pending);
    if (palette) updatePalette(palette, { issue: undefined, waiting: false });
    const timer =
      palette &&
      window.setTimeout(() => {
        if (owns(active) && isCurrent(anchor))
          updatePalette(palette, { waiting: true });
      }, 1000);
    let recovery: Extract<Operation, { kind: "unconfirmed" }> | undefined;
    try {
      let onReconciled!: (published: boolean) => void;
      const projection = new Promise<boolean>((resolve) => {
        onReconciled = resolve;
      });
      const result = await submitSelectedPostReaction(
        { account, channelId: post.channelId, userId },
        {
          post: { ...post, rootId: post.rootId || null },
          emoji,
          action,
          access,
        },
        active.lifetime.signal,
        onReconciled,
      );
      if (!owns(active) || badge?.revoked) return;
      if (result.kind === "unconfirmed") {
        if (!deniesBadge(accessFor.current(post.channelId), result.action))
          recovery = {
            kind: "unconfirmed",
            surface: source.surface,
            receipt: result,
          };
        if (palette) dismiss(palette);
        return;
      }
      if (result.kind === "applied") {
        if (palette) dismiss(palette);
        if (deniesBadge(accessFor.current(post.channelId), result.action))
          return;
        const name =
          result.action === "add"
            ? result.reaction.emojiName
            : result.emojiName;
        const { pending } = active.badges.get(post.id)?.get(name) ?? {};
        const confirmed: AcknowledgedBadge = {
          name,
          channelId: post.channelId,
          acknowledgedAt: performance.now(),
          previousObservation: post.reactionObservation,
          ...(result.action === "add"
            ? { action: "add", reaction: result.reaction }
            : { action: "remove" }),
        };
        // The successful write also satisfies a queued click with the same intent.
        setBadge(active, post.id, name, {
          acknowledged: confirmed,
          pending: pending?.action === result.action ? undefined : pending,
        });
        void projection.then((published) => {
          if (!ownsBadge(active, post.id, confirmed)) return;
          if (published) {
            removeIntent(active, post.id, confirmed);
            return;
          }
          confirmed.recovery = {
            kind: "acknowledged",
            surface: source.surface,
            receipt: {
              action: result.action,
              emojiName: name,
              target: result.target,
              check: (signal) =>
                checkSelectedReaction(
                  { account, userId },
                  result.target,
                  name,
                  signal,
                ),
            },
          };
          publishWrite(active, post.id);
          say(text.savedWithoutList);
        });
        return;
      }
      if (result.kind === "unauthorized") {
        sessionIssue("unauthorized");
        if (palette) dismiss(palette);
        return;
      }
      const issues = {
        limitReached: text.limit,
        limitUnknown: text.limitUnknown,
        emojiUnavailable: text.unavailable,
        permissionUnknown: text.checkingPermission,
        alreadyAdded: text.alreadyAdded,
        notAdded: text.notAdded,
        busy: text.busy,
        offline: text.offline,
        permissionDenied: text.permission,
        noTarget: text.permission,
        archived: text.permission,
      };
      const issue =
        result.kind === "refused"
          ? text.refused(result.action, result.refusal.status === 403)
          : issues[result.kind];
      if (palette) updatePalette(palette, { issue, waiting: false });
      else say(issue);
    } catch (error) {
      if (!owns(active) || badge?.revoked) return;
      const reason = readFailure(error);
      if (reason === "session" || reason === "unauthorized") return;
      const issue = reason === "forbidden" ? text.permission : text.failed;
      if (palette) updatePalette(palette, { issue, waiting: false });
      else say(issue);
    } finally {
      if (timer !== undefined) window.clearTimeout(timer);
      if (active.operations.get(post.id) === pending)
        setOperation(active, post.id, recovery);
      if (!badge) dispatchBadge(active, post.id);
    }
  }

  function ownsBadge(active: Owner, postId: string, badge: BadgeIntent) {
    const activity = active.badges.get(postId)?.get(badge.name);
    return (
      owns(active) &&
      (activity?.pending === badge || activity?.acknowledged === badge)
    );
  }

  async function check(source: Source) {
    const { post, anchor } = source;
    const active = owner.current;
    if (!active || active.account !== account || !isCurrent(anchor)) return;
    const access = getAccess(post.channelId);
    const operation = active.operations.get(post.id);
    const activities = [...(active.badges.get(post.id)?.values() ?? [])];
    const badge = activities.find(
      ({ pending, acknowledged }) => !pending && acknowledged?.recovery,
    )?.acknowledged;
    const previous =
      operation?.kind === "unconfirmed" ? operation : badge?.recovery;
    if (
      !access?.online ||
      !previous ||
      !permitsBadge(access, previous.receipt.action) ||
      previous.reading
    )
      return;

    const checking: CheckOperation = {
      ...previous,
      reading: true,
      failed: undefined,
    };
    const acknowledged = previous.kind === "acknowledged" ? badge : undefined;
    if (acknowledged) {
      acknowledged.recovery = checking;
      publishWrite(active, post.id);
    } else setOperation(active, post.id, { ...checking, kind: "unconfirmed" });
    const currentCheck = active.operations.get(post.id);
    const stillChecking = () =>
      owns(active) &&
      (acknowledged
        ? ownsBadge(active, post.id, acknowledged) &&
          acknowledged.recovery === checking
        : active.operations.get(post.id) === currentCheck);
    const acknowledgedAtStart = activities.flatMap(({ acknowledged }) =>
      acknowledged ? [acknowledged] : [],
    );
    const finishCheck = (
      covered: readonly AcknowledgedBadge[],
      message: string,
    ) => {
      const focused = isCurrent(anchor) && document.activeElement === anchor;
      const row = anchor.closest("article");
      for (const intent of covered) removeIntent(active, post.id, intent);
      if (!acknowledged) setOperation(active, post.id);
      dispatchBadge(active, post.id);
      if (focused && row) {
        requestAnimationFrame(() => {
          if (
            !isCurrent(row) ||
            (document.activeElement !== anchor &&
              document.activeElement !== document.body)
          )
            return;
          const counter = row.querySelector<HTMLElement>(
            `button[data-reaction-name="${CSS.escape(previous.receipt.emojiName)}"]`,
          );
          (counter ?? row).focus({ preventScroll: true });
        });
      }
      say(message);
    };
    try {
      const value = await previous.receipt.check(active.lifetime.signal);
      if (!stillChecking()) return;
      // This exact list covers the acknowledgements known when the read started.
      finishCheck(
        acknowledgedAtStart,
        acknowledged || value.own === (previous.receipt.action === "add")
          ? text.found
          : text.missing,
      );
    } catch (error) {
      if (!stillChecking()) return;
      const issue = readFailure(error);
      if (acknowledged && checking.covered) {
        finishCheck([acknowledged], text.found);
        return;
      }
      const failed = {
        ...previous,
        failed:
          issue === "forbidden" ? ("forbidden" as const) : ("network" as const),
        reading: false,
      };
      if (acknowledged) {
        acknowledged.recovery = failed;
        publishWrite(active, post.id);
      } else setOperation(active, post.id, { ...failed, kind: "unconfirmed" });
    }
  }

  const customEmojiId = useCallback(
    (name: string) => {
      const active = owner.current;
      if (!active || active.account !== account)
        return Promise.resolve(undefined);
      let found = active.names.get(name);
      if (!found) {
        found = account.readCustomEmoji(name, active.lifetime.signal).then(
          (result) => (result.kind === "found" ? result.emoji.id : undefined),
          () => {
            active.names.delete(name);
            return undefined;
          },
        );
        active.names.set(name, found);
      }
      return found;
    },
    [account],
  );

  const loadParticipants = useCallback(
    (channelId: string, ids: readonly string[]) => {
      const reads = new Map<Promise<ReactionConnectivity>, string[]>();
      const active = owner.current;
      if (active?.account !== account || active.lifetime.signal.aborted)
        return reads;
      const { signal } = active.lifetime;
      const authors = authorsFor(account);
      const selected = authors.select(ids);
      const missing = (id: string) => !selected().has(id);
      const requested = ids.filter((id) => isMattermostId(id) && missing(id));
      const { participantReads } = active;
      const newIds: string[] = [];
      for (const id of requested) {
        const joined = participantReads.get(id);
        if (joined) joined.channels.add(channelId);
        else newIds.push(id);
      }
      for (const batch of visibleProfileBatches(newIds)) {
        const pending: Promise<ReactionConnectivity> = (async () => {
          let dispatched = connectivity;
          try {
            await prepareSavedAuthors(
              account,
              () => batch.filter(missing),
              signal,
            );
            signal.throwIfAborted();
            const ids: string[] = [];
            for (const id of batch) {
              const joined = participantReads.get(id);
              if (!joined) continue;
              if (
                missing(id) &&
                [...joined.channels].some(
                  (channel) => accessFor.current(channel)?.online,
                )
              ) {
                ids.push(id);
              } else participantReads.delete(id);
            }
            if (!ids.length) return dispatched;
            dispatched = connectivityFor.current;
            const read = authors.begin(ids);
            try {
              const profiles = await account.refreshSavedProfiles(
                { ids, usernames: [] },
                signal,
              );
              signal.throwIfAborted();
              const received = new Map(
                profiles.map((profile) => [profile.id, profile]),
              );
              read.publish(
                ids.filter((id) => received.has(id)),
                (id) => received.get(id),
                "server",
              );
            } finally {
              read.stop();
            }
          } catch (error) {
            if (signal.aborted) return dispatched;
            const issue = workspaceFailure(error, "network");
            if (issue === "session" || issue === "unauthorized") {
              authors.close();
              sessionIssue(issue);
            }
          }
          return dispatched;
        })().finally(() => {
          for (const id of batch)
            if (participantReads.get(id)?.pending === pending)
              participantReads.delete(id);
        });
        for (const id of batch)
          participantReads.set(id, { pending, channels: new Set([channelId]) });
      }
      for (const id of requested) {
        const pending = participantReads.get(id)?.pending;
        if (!pending) continue;
        const covered = reads.get(pending);
        if (covered) covered.push(id);
        else reads.set(pending, [id]);
      }
      return reads;
    },
    [account, connectivity, sessionIssue],
  );

  const checkReaction = useCommittedCallback(check);
  const recovery = useMemo(
    () => ({
      check: checkReaction,
      statusSurface(post: Post, origin: PostSurface): PostSurface {
        return threadRootId === (post.rootId || post.id) &&
          (preferThread || origin === "thread")
          ? "thread"
          : "channel";
      },
    }),
    [checkReaction, threadRootId, preferThread],
  );
  const submitFromBadge = useCommittedCallback(submitBadge);
  const submitFromToolbar = useCommittedCallback(submit);
  const toolbar = useMemo(
    () => ({
      account,
      userId,
      text,
      customEmojiId,
      open,
      submit: submitFromToolbar,
    }),
    [account, userId, text, customEmojiId, open, submitFromToolbar],
  );

  const visibleOverlay =
    overlay?.presentation === presentation &&
    !account.lifetime.aborted &&
    getAccess(overlay.post.channelId)
      ? overlay
      : null;
  const [channelAccess, channelOnline, channelDialog] = useTimelineAccess(
    channelId,
    getAccess,
  );
  const [inboxAccess, inboxOnline, inboxDialog] = useTimelineAccess(
    inboxChannelId,
    getAccess,
  );
  const aliases = useMemo(
    () => reactionAliases(account.lifetime),
    [account.lifetime],
  );
  useLayoutEffect(
    () => aliases.publish(aliasProfiles),
    [aliases, aliasProfiles],
  );
  const { format } = profileDestination;
  // Holds and delayed focus must still belong to the route where they began.
  const captureRoute = useCommittedCallback(() => isCurrent);
  const display = useMemo(
    () => ({
      account,
      userId,
      language,
      text,
      connectivity,
      customEmojiId,
      captureRoute,
      open,
      submitBadge: submitFromBadge,
      online: (id: string) =>
        id === channelId ? channelOnline : id === inboxChannelId && inboxOnline,
      loadParticipants,
      aliases,
      format,
    }),
    [
      account,
      userId,
      language,
      text,
      connectivity,
      customEmojiId,
      captureRoute,
      open,
      submitFromBadge,
      channelId,
      inboxChannelId,
      channelOnline,
      inboxOnline,
      loadParticipants,
      aliases,
      format,
    ],
  );
  const timeline = useMemo(
    () => ({
      toolbar,
      access: accessForChannel(channelAccess, inboxAccess),
    }),
    [toolbar, channelAccess, inboxAccess],
  );
  // A signed history update can render the workspace without changing any
  // dialog inputs. Keep callbacks current without propagating that render.
  const choose = useCommittedCallback(profileDestination.choose);
  const refresh = useCommittedCallback(profileDestination.refresh);
  const report = useCommittedCallback(sessionIssue);
  const { directory } = profileDestination;
  return useMemo(
    () => ({
      ...timeline.toolbar,
      timeline,
      display,
      language: display.language,
      isCurrent,
      getAccess: accessForChannel(channelDialog, inboxDialog),
      profileDestination: {
        format: display.format,
        directory,
        refresh,
        choose,
        sessionIssue: report,
      },
      writes: session.writes,
      recovery,
      feedback: presentation.feedback,
      overlay: visibleOverlay,
      dismiss,
    }),
    [
      timeline,
      display,
      channelDialog,
      inboxDialog,
      directory,
      refresh,
      choose,
      report,
      session.writes,
      recovery,
      presentation.feedback,
      visibleOverlay,
      isCurrent,
      dismiss,
    ],
  );
}
