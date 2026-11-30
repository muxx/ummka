import {
  createContext,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { EntryLanguage } from "../entry/language.ts";
import type { RecentEmoji } from "../mattermost/account-recent-emoji.ts";
import type { NameFormat } from "../mattermost/channel-profiles.ts";
import type { LocalPost } from "../mattermost/local-history.ts";
import type { TeamSidebar } from "../mattermost/team-sidebar.ts";
import { composerEmojiHistory } from "./composer-emoji-history.ts";
import type { PostReactionAccess } from "./post-reaction-actions.ts";
import { submitSelectedPostReaction } from "./submit-selected-post-reaction.ts";
import type { PostSurface } from "./use-own-published-post.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { type WorkspaceRead, workspaceFailure } from "./workspace-data.ts";

type Result = Awaited<ReturnType<typeof submitSelectedPostReaction>>;
type Unconfirmed = Extract<Result, { kind: "unconfirmed" }>;
type Post = Pick<
  LocalPost,
  "id" | "channelId" | "rootId" | "type" | "reactions"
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

type Operation =
  | { kind: "pending" }
  | {
      kind: "unconfirmed";
      surface: PostSurface;
      receipt: Unconfirmed;
      reading?: boolean;
      failed?: "network" | "forbidden";
    };

type Overlay = (Source & { key: object }) &
  (
    | {
        kind: "palette";
        anchor: HTMLButtonElement;
        keyboard: boolean;
        issue?: string;
        waiting?: boolean;
      }
    | { kind: "participants"; name?: string }
  );

type Owner = {
  account: WorkspaceConnection;
  lifetime: AbortController;
  operations: Map<string, Operation>;
  names: Map<string, Promise<string | undefined>>;
};

const publishedReactionText = {
  en: {
    add: "Add reaction",
    remove: "Remove reaction",
    more: "Other emoji",
    check: "Check",
    participants: "Reaction participants",
    view: "Reaction participants",
    emojiTabs: "Reaction emoji",
    unknownProfiles: "Profiles haven’t been downloaded to this device.",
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
    checking: "Checking reactions…",
    checkFailed: "Couldn’t check. The reaction is still unconfirmed.",
    checkRefused: "The server refused to check the reaction.",
    found: "Reaction confirmed.",
    missing: "The requested reaction change isn’t present.",
    profile: "Profile",
    back: "Back",
    close: "Close",
    you: "You",
    others: (count: number) => `${count} more`,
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
    checking: "Проверяем реакции…",
    checkFailed: "Не проверили: нет связи",
    checkRefused: "Не проверили: сервер отказал",
    found: "Состояние реакции подтверждено",
    missing: "Запрошенное изменение реакции не найдено",
    profile: "Профиль",
    back: "Назад",
    close: "Закрыть",
    you: "Вы",
    others: (count: number) => `ещё ${count}`,
    reaction: (name: string, count: number, people: string) =>
      `Реакция ${name}, ${count}${people ? `: ${people}` : ""}`,
  },
};

export const PublishedReactions = createContext<ReturnType<
  typeof usePublishedReactions
> | null>(null);

export function usePublishedReactions({
  account,
  userId,
  language,
  route,
  threadRootId,
  preferThread,
  getAccess,
  participant,
  profileDestination,
  sessionIssue,
}: {
  account: WorkspaceConnection;
  userId: string;
  language: EntryLanguage;
  route: string;
  threadRootId?: string;
  preferThread: boolean;
  getAccess(channelId: string): PostReactionAccess | undefined;
  participant(userId: string): { name: string; username: string } | undefined;
  profileDestination: Omit<ReactionProfileDestination, "sessionIssue">;
  sessionIssue(issue: "session" | "unauthorized"): void;
}) {
  const presentation = useMemo(() => ({ route, account }), [route, account]);
  const current = useRef<typeof presentation | null>(null);
  const owner = useRef<Owner | null>(null);
  const [operations, setOperations] = useState<ReadonlyMap<string, Operation>>(
    () => new Map(),
  );
  const [overlay, setOverlay] = useState<
    (Overlay & { presentation: typeof presentation }) | null
  >(null);
  const [notice, setNotice] = useState<{
    text: string;
    presentation: typeof presentation;
  }>();
  const text = publishedReactionText[language];

  useLayoutEffect(() => {
    current.current = presentation;
    return () => {
      current.current = null;
    };
  }, [presentation]);
  useLayoutEffect(() => {
    const active = {
      account,
      lifetime: new AbortController(),
      operations: new Map<string, Operation>(),
      names: new Map<string, Promise<string | undefined>>(),
    };
    owner.current = active;
    setOperations(active.operations);
    void composerEmojiHistory(account).refresh();
    return () => {
      owner.current = null;
      active.lifetime.abort();
    };
  }, [account]);

  function isCurrent(anchor?: HTMLElement) {
    return current.current === presentation && (!anchor || anchor.isConnected);
  }
  function owns(active: Owner) {
    return owner.current === active && !active.lifetime.signal.aborted;
  }
  function setOperation(active: Owner, postId: string, operation?: Operation) {
    if (!owns(active)) return;
    if (operation) active.operations.set(postId, operation);
    else active.operations.delete(postId);
    setOperations(new Map(active.operations));
  }
  function say(message: string) {
    if (isCurrent()) setNotice({ text: message, presentation });
  }
  function open(
    source:
      | Omit<Overlay & { kind: "palette" }, "key">
      | Omit<Overlay & { kind: "participants" }, "key">,
  ) {
    if (!isCurrent(source.anchor)) return;
    setOverlay({ ...source, key: {}, presentation });
  }
  function dismiss(key: object) {
    setOverlay((previous) => (previous?.key === key ? null : previous));
  }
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
  ) {
    const active = owner.current;
    const { post, anchor } = source;
    if (
      !active ||
      active.account !== account ||
      !isCurrent(anchor) ||
      active.operations.has(post.id)
    )
      return;
    const access = getAccess(post.channelId);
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
    let unconfirmed: Operation | undefined;
    try {
      const result = await submitSelectedPostReaction(
        { account, channelId: post.channelId, userId },
        {
          post: { ...post, rootId: post.rootId || null },
          emoji,
          action,
          access,
        },
        active.lifetime.signal,
      );
      if (!owns(active)) return;
      if (result.kind === "unconfirmed") {
        unconfirmed = {
          kind: "unconfirmed",
          surface: source.surface,
          receipt: result,
        };
        if (palette) dismiss(palette);
        return;
      }
      if (result.kind === "applied") {
        if (palette) dismiss(palette);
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
      if (!owns(active)) return;
      const reason = readFailure(error);
      if (reason === "session" || reason === "unauthorized") return;
      const issue = reason === "forbidden" ? text.permission : text.failed;
      if (palette) updatePalette(palette, { issue, waiting: false });
      else say(issue);
    } finally {
      if (timer !== undefined) window.clearTimeout(timer);
      if (active.operations.get(post.id) === pending)
        setOperation(active, post.id, unconfirmed);
    }
  }

  async function check(source: Source) {
    const { post, anchor } = source;
    const active = owner.current;
    const previous = active?.operations.get(post.id);
    const access = getAccess(post.channelId);
    if (
      !access?.online ||
      !active ||
      active.account !== account ||
      !isCurrent(anchor) ||
      previous?.kind !== "unconfirmed" ||
      previous.reading
    )
      return;
    const checking = { ...previous, reading: true, failed: undefined };
    setOperation(active, post.id, checking);
    try {
      const value = await previous.receipt.check(active.lifetime.signal);
      if (!owns(active)) return;
      const focused = isCurrent(anchor) && document.activeElement === anchor;
      const row = anchor.closest("article");
      setOperation(active, post.id);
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
      say(
        value.own === (previous.receipt.action === "add")
          ? text.found
          : text.missing,
      );
    } catch (error) {
      if (!owns(active)) return;
      const issue = readFailure(error);
      if (active.operations.get(post.id) === checking)
        setOperation(active, post.id, {
          ...previous,
          failed: issue === "forbidden" ? "forbidden" : "network",
          reading: false,
        });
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

  return {
    userId,
    language,
    text,
    account,
    getAccess,
    profileDestination: { ...profileDestination, sessionIssue },
    operation: (postId: string) => operations.get(postId),
    statusSurface(post: Post) {
      const operation = operations.get(post.id);
      return threadRootId === (post.rootId || post.id) &&
        (preferThread ||
          (operation?.kind === "unconfirmed" && operation.surface === "thread"))
        ? "thread"
        : "channel";
    },
    participant(id: string) {
      const person = participant(id);
      return id === userId
        ? { name: text.you, username: person?.username, initial: person?.name }
        : person && { ...person, initial: person.name };
    },
    notice: notice?.presentation === presentation ? notice.text : "",
    overlay:
      overlay?.presentation === presentation &&
      !account.lifetime.aborted &&
      getAccess(overlay.post.channelId)
        ? overlay
        : null,
    isCurrent,
    open,
    dismiss,
    submit,
    check,
    customEmojiId,
  };
}
