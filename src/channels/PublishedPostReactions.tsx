import {
  type ContextType,
  type KeyboardEvent,
  type MouseEvent,
  memo,
  type PointerEvent,
  type TouchEvent,
  use,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { isMobile } from "../build-platform.ts";
import { firesTouchEvents } from "../controls/button-activation.ts";
import { FeedbackNotice } from "../controls/FeedbackNotice.tsx";
import { observeTextTooltipActivity } from "../controls/text-tooltip.ts";
import { preventSelectionDuringTouch } from "../controls/touch-hold.ts";
import { prefersActionSheet, WindowDialog } from "../controls/WindowDialog.tsx";
import { formatList } from "../entry/language.ts";
import { teammateName } from "../mattermost/channel-profiles.ts";
import type { LocalPost } from "../mattermost/local-history.ts";
import {
  ComposerEmojiPicker,
  ServerEmojiFace,
} from "./ComposerEmojiPicker.tsx";
import { composerEmojiHistory } from "./composer-emoji-history.ts";
import { DisplayPreferences } from "./display-preferences.ts";
import { ComposerEmojiModal } from "./EmojiPaletteDialog.tsx";
import type { EmojiGridEntry } from "./emoji-grid-layout.ts";
import { ProfileAvatar } from "./ProfileAvatar.tsx";
import {
  observeProfilePosition,
  placeProfileCard,
} from "./place-profile-card.ts";
import {
  type PostReactionAccess,
  postReactionBadges,
  postReactionDecision,
  resolveStandardReaction,
} from "./post-reaction-actions.ts";
import { firstGrapheme } from "./profile-initials.ts";
import { ReactionParticipantProfile } from "./ReactionParticipantProfile.tsx";
import {
  useStandardEmojiLookup,
  useStandardEmojiLookupState,
} from "./standard-emoji-lookup.ts";
import {
  PostReactionOverlay,
  PostReactionWrite,
} from "./TimelinePostProvider.tsx";
import { useCommittedCallback } from "./use-committed-callback.ts";
import type { PostSurface } from "./use-own-published-post.ts";
import {
  PublishedReactions,
  ReactionDisplay,
  ReactionRecovery,
  type ReactionWrite,
  TimelineReactions,
} from "./use-published-reactions.ts";
import { authorsFor } from "./warm-author-profiles.ts";
import "./published-post-reactions.css";

type Reactions = NonNullable<ContextType<typeof PublishedReactions>>;
type BadgeScope = Reactions["display"];
type Post = Pick<
  LocalPost,
  "id" | "channelId" | "rootId" | "type" | "reactions" | "reactionObservation"
>;
type Source = { post: Post; surface: PostSurface };
const empty: NonNullable<Post["reactions"]> = [];
const unavailableAccess = {
  online: false,
  archived: true,
  add: "unknown",
  remove: "unknown",
  uniqueLimit: undefined,
} as const;

export function supportsReactions(post: Post) {
  return !post.type.startsWith("system_") && post.type !== "burn_on_read";
}

export function acknowledgedReactionRows(
  userId: string,
  reactions: Post["reactions"],
  {
    archived,
    add,
    remove,
  }: Pick<
    PostReactionAccess,
    "archived" | "add" | "remove"
  > = unavailableAccess,
  activities: ReactionWrite["badges"],
) {
  let rows = reactions ?? empty;
  if (!archived) {
    for (const { acknowledged } of activities?.values() ?? []) {
      if (!acknowledged) continue;
      const owns = (row: (typeof rows)[number]) =>
        row.userId === userId && row.emojiName === acknowledged.name;
      if (
        acknowledged.action === "add" &&
        add === "allowed" &&
        !rows.some(owns)
      )
        rows = [...rows, acknowledged.reaction];
      if (
        acknowledged.action === "remove" &&
        remove === "allowed" &&
        rows.some(owns)
      )
        rows = rows.filter((row) => !owns(row));
    }
  }
  return rows;
}

function useAcknowledgedReactions(
  userId: string,
  post: Post,
  access: Pick<PostReactionAccess, "archived" | "add" | "remove">,
  activities: ReactionWrite["badges"],
) {
  const { id, reactions } = post;
  const { archived, add, remove } = access;
  return useMemo(() => {
    const rows = acknowledgedReactionRows(
      userId,
      reactions,
      { archived, add, remove },
      activities,
    );
    return { rows, badges: postReactionBadges(id, userId, rows) };
  }, [id, userId, reactions, activities, archived, add, remove]);
}

// Keep display order, grouping once per snapshot instead of scanning the post
// for each badge. Equivalent snapshots produce identical primitive props.
function participantKeys(rows: Post["reactions"]) {
  const groups = new Map<string, Set<string>>();
  for (const { emojiName, userId } of rows ?? empty) {
    const group = groups.get(emojiName);
    if (group) group.add(userId);
    else groups.set(emojiName, new Set([userId]));
  }
  return new Map(
    Array.from(groups, ([name, ids]) => [name, JSON.stringify([...ids])]),
  );
}

function useReactionParticipants(
  scope: BadgeScope,
  {
    postId,
    channelId,
    participantKey,
    name,
    open,
    viewingProfile = false,
    reactions,
  }: {
    postId: string;
    channelId: string;
    participantKey: string | undefined;
    name: string | undefined;
    open: boolean;
    viewingProfile?: boolean;
    reactions?: Post["reactions"];
  },
) {
  const { account, connectivity, loadParticipants, userId } = scope;
  const online = scope.online(channelId);
  const authors = authorsFor(account);
  const view = useMemo(
    () => ({ account, postId, open, pending: new Set<string>() }),
    [account, postId, open],
  );
  const activeView = useRef<typeof view | null>(null);
  const ids = useMemo(
    (): string[] => (participantKey ? JSON.parse(participantKey) : []),
    [participantKey],
  );
  const lookupIds = useMemo(() => [...ids].sort(), [ids]);
  const select = useMemo(() => authors.select(lookupIds), [authors, lookupIds]);
  const profiles = useSyncExternalStore(authors.subscribe, select);
  const { aliases } = scope;
  const labelFormat = reactions ? undefined : scope.format;
  const selectAliases = useMemo(
    () =>
      aliases.select(
        lookupIds.filter((id) => !profiles.has(id)),
        labelFormat,
      ),
    [aliases, lookupIds, profiles, labelFormat],
  );
  const fallback = useSyncExternalStore(aliases.subscribe, selectAliases);
  const query = useMemo(
    () => ({ channelId, name, connectivity, view, viewingProfile }),
    [channelId, name, connectivity, view, viewingProfile],
  );
  const lastSelection = useRef<{
    query: typeof query;
    ids: ReadonlySet<string>;
  } | null>(null);
  const [unresolved, setUnresolved] = useState<{
    account: typeof account;
    postId: string;
    ids: ReadonlySet<string>;
  }>();
  const unresolvedIds =
    unresolved?.account === account && unresolved.postId === postId
      ? unresolved.ids
      : undefined;
  const settleRead = useEffectEvent(
    (
      source: typeof view,
      dispatched: typeof connectivity,
      covered: readonly string[],
    ): void => {
      if (activeView.current !== source) return;
      const loaded = authors.select(covered)();
      // The roster can switch emoji tabs. A badge only tracks its own group.
      const present = new Set(reactions?.map((row) => row.userId) ?? ids);
      setUnresolved((current) => {
        const ids = new Set(
          current?.account === account && current.postId === postId
            ? [...current.ids].filter((id) => present.has(id))
            : [],
        );
        for (const id of covered) {
          if (loaded.has(id) || !present.has(id)) ids.delete(id);
          else ids.add(id);
        }
        return { account, postId, ids };
      });
      if (online && dispatched !== connectivity && !viewingProfile)
        readParticipants(covered);
    },
  );
  const readParticipants = useEffectEvent(
    (requested: readonly string[]): void => {
      const started = query;
      const known = select();
      const selected = new Set(lookupIds);
      const { pending } = started.view;
      const missing = requested.filter(
        (id) =>
          selected.has(id) &&
          id !== userId &&
          !known.has(id) &&
          !pending.has(id),
      );
      if (!missing.length) return;
      for (const [read, covered] of loadParticipants(
        started.channelId,
        missing,
      )) {
        for (const id of covered) pending.add(id);
        void read.then((dispatched) => {
          for (const id of covered) pending.delete(id);
          settleRead(started.view, dispatched, covered);
        });
      }
    },
  );
  useLayoutEffect(() => {
    activeView.current = view.open ? view : null;
    return () => {
      activeView.current = null;
      lastSelection.current = null;
      authors.pin(view, []);
    };
  }, [authors, view]);
  useLayoutEffect(() => {
    if (!query.view.open) return;
    authors.pin(query.view, lookupIds);
    if (query.viewingProfile || query.name === undefined) return;
    const previous = lastSelection.current;
    lastSelection.current = { query, ids: new Set(lookupIds) };
    readParticipants(
      previous?.query === query
        ? lookupIds.filter((id) => !previous.ids.has(id))
        : lookupIds,
    );
  }, [authors, lookupIds, query]);

  return {
    ids,
    showUnknown(id: string) {
      return !online || unresolvedIds?.has(id) === true;
    },
    person(id: string) {
      const observed = profiles.get(id);
      if (observed === null) return null;
      const profile = observed ?? fallback.get(id);
      const person = profile
        ? {
            name: teammateName(profile, scope.format),
            username: profile.username,
            profile,
          }
        : undefined;
      return id === userId
        ? {
            name: scope.text.you,
            username: person?.username,
            initial: person?.name,
            profile: person?.profile,
          }
        : person && { ...person, initial: person.name };
    },
  };
}

// Keep feedback local to its route. Reporting a failed refresh must not
// republish the workspace context to an unrelated open picker.
export function ReactionFeedback({ feedback }: Pick<Reactions, "feedback">) {
  const [notice, setNotice] = useState<{
    source: Reactions["feedback"];
    sequence: number;
    text: string;
  }>();
  useImperativeHandle(
    feedback,
    () => (text: string) => {
      setNotice((previous) => ({
        source: feedback,
        sequence: (previous?.sequence ?? 0) + 1,
        text,
      }));
    },
    [feedback],
  );
  return (
    <div role="status">
      {notice?.source === feedback && (
        <FeedbackNotice key={notice.sequence}>{notice.text}</FeedbackNotice>
      )}
    </div>
  );
}

export function ReactionIcon({ add = false }: { add?: boolean }) {
  return (
    <svg
      aria-hidden="true"
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {add ? (
        <path d="M17 19a9 9 0 1 1 2.3-2.3M9 10h.01M15 10h.01m-5.5 5a3.5 3.5 0 0 0 5 0M19 16v6m-3-3h6" />
      ) : (
        <>
          <circle cx="12" cy="12" r="9" />
          <path d="M9 10h.01M15 10h.01m-5.5 5a3.5 3.5 0 0 0 5 0" />
        </>
      )}
    </svg>
  );
}

function ReactionFace({
  scope,
  name,
  customId,
  badge = false,
}: {
  scope: Pick<Reactions, "account" | "customEmojiId">;
  name: string;
  customId?: string;
  badge?: boolean;
}) {
  const lookup = useStandardEmojiLookupState();
  const glyph = lookup?.(name)?.glyph;
  const [custom, setCustom] = useState<{
    name: string;
    account: Reactions["account"];
    id?: string;
  }>();
  const visible = useRef<HTMLSpanElement>(null);
  const { account, customEmojiId } = scope;
  useEffect(() => {
    const target = visible.current;
    if (!lookup || !target || glyph || customId) return;
    let cancelled = false;
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      void customEmojiId(name).then((id) => {
        if (!cancelled) setCustom({ name, account, id });
      });
    });
    observer.observe(target);
    return () => {
      cancelled = true;
      observer.disconnect();
    };
  }, [lookup, glyph, customId, account, name, customEmojiId]);
  const resolved =
    custom?.account === account && custom.name === name ? custom : undefined;
  const id = customId ?? resolved?.id;
  const pending = badge && lookup !== null && !id && !glyph && !resolved;
  return (
    <span
      className="post-reaction-face"
      ref={visible}
      aria-hidden="true"
      data-face={glyph ? "standard" : pending ? "pending" : undefined}
    >
      {id ? (
        <ServerEmojiFace account={account} id={id} key={id} />
      ) : (
        (glyph ?? (pending ? null : `:${name}:`))
      )}
    </span>
  );
}

export const PostReactionToolbar = memo(function PostReactionToolbar({
  post,
  surface,
  menuAnchor,
  dismiss,
}: Source & {
  menuAnchor?: HTMLButtonElement;
  dismiss?: () => void;
}) {
  const showQuick =
    useContext(DisplayPreferences)?.oneClickReactionsEnabled === true;
  const scope = useContext(TimelineReactions);
  const overlay = useContext(PostReactionOverlay);
  const write = useContext(PostReactionWrite);
  const access = scope?.access(post.channelId);
  if (
    !scope ||
    !access ||
    access.archived ||
    (access.add !== "allowed" && access.remove !== "allowed") ||
    !supportsReactions(post)
  )
    return null;
  return (
    <ReactionToolbar
      scope={scope.toolbar}
      showQuick={showQuick}
      add={access.add}
      remove={access.remove}
      activities={write?.badges}
      blocked={write?.operation?.kind}
      paletteAnchor={overlay?.paletteId}
      post={post}
      surface={surface}
      menuAnchor={menuAnchor}
      dismiss={dismiss}
    />
  );
});
const ReactionToolbar = memo(function ReactionToolbar({
  scope,
  showQuick,
  add,
  remove,
  activities,
  blocked,
  paletteAnchor,
  post,
  surface,
  menuAnchor,
  dismiss,
}: Source & {
  scope: Reactions["timeline"]["toolbar"];
  showQuick: boolean;
  add: PostReactionAccess["add"];
  remove: PostReactionAccess["remove"];
  activities: ReactionWrite["badges"];
  blocked?: NonNullable<ReactionWrite["operation"]>["kind"];
  paletteAnchor?: string;
  menuAnchor?: HTMLButtonElement;
  dismiss?: () => void;
}) {
  const paletteId = useId();
  const paletteOpen = paletteAnchor === paletteId;
  const history = composerEmojiHistory(scope.account);
  const recent = useSyncExternalStore(
    history.subscribe,
    showQuick ? history.getQuickReactions : () => null,
  );
  const standard = useStandardEmojiLookup();
  const access = { archived: false, add, remove };
  const { badges } = useAcknowledgedReactions(
    scope.userId,
    post,
    access,
    activities,
  );
  const allowPalette = access.add === "allowed";
  const quick = recent
    ? recent.flatMap((entry) => {
        const target =
          entry.kind === "standard"
            ? resolveStandardReaction(badges, entry.name, standard)?.wire
            : entry.name;
        return target
          ? [
              {
                entry,
                mine: Boolean(badges.get(target)?.own),
                known:
                  post.reactions !== undefined ||
                  activities?.get(target)?.acknowledged !== undefined,
              },
            ]
          : [];
      })
    : [];
  function launch(event: MouseEvent<HTMLButtonElement>) {
    const anchor = menuAnchor ?? event.currentTarget;
    dismiss?.();
    scope.open({
      kind: "palette",
      post,
      surface,
      anchor,
      keyboard: event.detail === 0,
    });
  }
  return (
    <div
      className={
        menuAnchor ? "post-reaction-menu-tools" : "post-reaction-toolbar"
      }
    >
      {quick.map(({ entry, mine, known }) => {
        const name = entry.name;
        const action = mine ? "remove" : "add";
        const unavailable = Boolean(blocked) || access[action] !== "allowed";
        return (
          <button
            key={name}
            type="button"
            className="post-reaction-quick"
            aria-pressed={mine}
            aria-disabled={unavailable || undefined}
            aria-busy={blocked === "pending" || undefined}
            aria-label={`${scope.text[action]} :${name}:`}
            data-tooltip={`:${name}:`}
            onClick={(event) => {
              if (unavailable) return;
              const anchor = menuAnchor ?? event.currentTarget;
              dismiss?.();
              void scope.submit(
                { post, surface, anchor },
                entry,
                undefined,
                known ? action : "toggle",
              );
            }}
          >
            <ReactionFace
              scope={scope}
              name={name}
              customId={entry.kind === "custom" ? entry.id : undefined}
            />
          </button>
        );
      })}
      {allowPalette && (
        <button
          type="button"
          id={paletteId}
          className="post-reaction-palette"
          aria-haspopup="dialog"
          aria-expanded={paletteOpen}
          data-post-tools-open={paletteOpen || undefined}
          aria-label={scope.text.add}
          data-tooltip={scope.text.add}
          aria-disabled={Boolean(blocked) || undefined}
          onClick={(event) => {
            if (!blocked) launch(event);
          }}
        >
          <ReactionIcon />
          {menuAnchor && (
            <span>{quick.length ? scope.text.more : scope.text.add}</span>
          )}
        </button>
      )}
    </div>
  );
});

export function PostReactionPeopleAction({
  post,
  surface,
  anchor,
  dismiss,
}: Source & { anchor: HTMLButtonElement; dismiss: () => void }) {
  const scope = supportsReactions(post) ? use(PublishedReactions) : null;
  const access = scope?.getAccess(post.channelId) ?? unavailableAccess;
  const { rows } = useAcknowledgedReactions(
    scope?.userId ?? "",
    post,
    access,
    use(PostReactionWrite)?.badges,
  );
  if (!scope || !rows.length) return null;
  return (
    <button
      type="button"
      onClick={() => {
        dismiss();
        scope.open({ kind: "participants", post, surface, anchor });
      }}
    >
      <ReactionIcon />
      {scope.text.view}
    </button>
  );
}

function useBadgeTouch(
  captureRoute: BadgeScope["captureRoute"],
  openParticipants: (anchor: HTMLElement) => void,
) {
  const touch = useRef<{
    x: number;
    y: number;
    timer?: number;
    ownsRoute: ReturnType<BadgeScope["captureRoute"]>;
    consumed: boolean;
  }>(undefined);
  function clearHoldTimer() {
    window.clearTimeout(touch.current?.timer);
  }
  // The WebView can send contextmenu or click after pointerup cancels the timer.
  function consumeTouch(anchor: HTMLElement) {
    const press = touch.current;
    if (!press) return true;
    clearHoldTimer();
    if (press.consumed || !press.ownsRoute(anchor)) return false;
    press.consumed = true;
    return true;
  }
  useEffect(() => () => window.clearTimeout(touch.current?.timer), []);

  function cancel() {
    clearHoldTimer();
    if (touch.current) touch.current.consumed = true;
  }
  function begin(
    { clientX: x, clientY: y }: { clientX: number; clientY: number },
    anchor?: HTMLElement,
  ) {
    clearHoldTimer();
    touch.current = {
      x,
      y,
      ownsRoute: captureRoute(),
      consumed: false,
      // Touch-only engines already dispatch the native context menu.
      timer:
        anchor &&
        window.setTimeout(() => {
          if (consumeTouch(anchor)) openParticipants(anchor);
        }, 350),
    };
  }
  function move({ clientX, clientY }: { clientX: number; clientY: number }) {
    const press = touch.current;
    if (press && Math.hypot(clientX - press.x, clientY - press.y) > 8) cancel();
  }
  const legacy = typeof window.PointerEvent !== "function";
  function independentMouse(event: MouseEvent<HTMLElement>) {
    return legacy && firesTouchEvents(event.nativeEvent) === false;
  }
  return {
    acceptClick(event: MouseEvent<HTMLElement>) {
      if (!event.detail || independentMouse(event)) return true;
      const accepted = consumeTouch(event.currentTarget);
      touch.current = undefined;
      return accepted;
    },
    handlers: {
      onPointerDown(event: PointerEvent<HTMLElement>) {
        if (!event.isPrimary) return cancel();
        if (event.pointerType === "touch") {
          preventSelectionDuringTouch(event.nativeEvent, cancel);
          begin(event, event.currentTarget);
        } else {
          clearHoldTimer();
          touch.current = undefined;
        }
      },
      onPointerMove: move,
      onPointerUp: clearHoldTimer,
      onPointerCancel: cancel,
      onTouchStart(event: TouchEvent<HTMLElement>) {
        if (!legacy) return;
        if (event.touches.length === 1) {
          preventSelectionDuringTouch(event.nativeEvent, cancel);
          begin(event.touches[0]);
        } else cancel();
      },
      onTouchMove(event: TouchEvent<HTMLElement>) {
        if (legacy && event.touches.length === 1) move(event.touches[0]);
      },
      onTouchCancel: legacy ? cancel : undefined,
      onContextMenu(event: MouseEvent<HTMLElement>) {
        event.preventDefault();
        if (independentMouse(event) || consumeTouch(event.currentTarget))
          openParticipants(event.currentTarget);
      },
    },
  };
}

const Badge = memo(function Badge({
  scope,
  postId,
  channelId,
  participantKey,
  postForAction,
  name,
  count,
  own,
  surface,
  action,
  blocked,
  pending,
}: {
  scope: BadgeScope;
  postId: string;
  channelId: string;
  participantKey: string | undefined;
  postForAction?: () => Post;
  name: string;
  count: number;
  own: boolean;
  surface?: PostSurface;
  action?: "add" | "remove";
  blocked?: boolean;
  pending?: boolean;
}) {
  const node = useRef<HTMLElement>(null);
  const [hintOpen, setHintOpen] = useState(false);
  const registerHint = useCallback((element: HTMLElement | null) => {
    if (!element) return;
    node.current = element;
    const stop = observeTextTooltipActivity(element, setHintOpen);
    return () => {
      stop();
      node.current = null;
      setHintOpen(false);
    };
  }, []);
  const { captureRoute } = scope;
  const participants = useReactionParticipants(scope, {
    postId,
    channelId,
    participantKey,
    name,
    open: hintOpen,
  });
  const names = own ? [scope.text.you] : [];
  let otherCount = 0;
  for (const id of participants.ids) {
    if (id === scope.userId) continue;
    const person = participants.person(id);
    if (person) names.push(person.name);
    else if (person === null || participants.showUnknown(id)) otherCount++;
  }
  const people = [
    ...names,
    ...(otherCount ? [scope.text.others(otherCount)] : []),
  ].join(", ");
  const label = scope.text.reaction(name, count, people);
  const visibleNames = names.slice(0, 32);
  const remaining = names.length - visibleNames.length + otherCount;
  const participantHint = !visibleNames.length
    ? remaining
      ? scope.text.participantCount(remaining)
      : ""
    : remaining > 0
      ? `${visibleNames.join(", ")} ${scope.text.andOthers(remaining)}`
      : formatList(scope.language, visibleNames);

  useLayoutEffect(() => {
    const button = node.current;
    const row = button?.closest("article");
    return () => {
      if (!row || !button || document.activeElement !== button) return;
      const ownsRow = captureRoute();
      requestAnimationFrame(() => {
        if (!ownsRow(row) || document.activeElement !== document.body) return;
        const action = [
          ...row.querySelectorAll<HTMLElement>(
            ".post-reaction-palette, .timeline-post-actions",
          ),
        ].find((control) => control.getClientRects().length > 0);
        (action ?? row).focus({ preventScroll: true });
      });
    };
  }, [captureRoute]);

  function openParticipants(anchor: HTMLElement) {
    if (surface && postForAction)
      scope.open({
        kind: "participants",
        post: postForAction(),
        surface,
        anchor,
        name,
      });
  }
  const { handlers: touchHandlers, acceptClick } = useBadgeTouch(
    captureRoute,
    openParticipants,
  );
  const handlers = {
    ...touchHandlers,
    onKeyDown(event: KeyboardEvent<HTMLElement>) {
      if (
        event.key === "ContextMenu" ||
        (event.shiftKey && event.key === "F10")
      ) {
        event.preventDefault();
        event.stopPropagation();
        openParticipants(event.currentTarget);
      } else if (
        (blocked || event.repeat) &&
        (event.key === " " || event.key === "Enter")
      ) {
        event.preventDefault();
      }
    },
  };
  const badge = {
    ref: registerHint,
    className: "post-reaction",
    "data-reaction-name": name,
    "aria-label": label,
    "data-tooltip": participantHint,
    ...(surface && { ...handlers, "aria-keyshortcuts": "Shift+F10" }),
  };
  const inside = (
    <>
      <ReactionFace scope={scope} name={name} badge />
      <span>{count}</span>
    </>
  );
  return surface && action && postForAction ? (
    <button
      {...badge}
      type="button"
      aria-pressed={own}
      aria-disabled={blocked || undefined}
      aria-busy={pending || undefined}
      onClick={(event) => {
        if (acceptClick(event) && !blocked)
          scope.submitBadge(
            { post: postForAction(), surface, anchor: event.currentTarget },
            name,
            action,
          );
      }}
    >
      {inside}
    </button>
  ) : (
    <span {...badge} role="img" data-own={own || undefined}>
      {inside}
    </span>
  );
});

export function PublishedPostReactions({
  post,
  surface,
}: Source | { post: Post; surface: "summary" }) {
  if (!supportsReactions(post)) return null;
  if (surface === "summary") {
    const scope = use(ReactionDisplay);
    if (!scope) return null;
    const keys = participantKeys(post.reactions);
    // Received snapshots contain only peers. Never overlay local writes or
    // attach post controls inside the button that opens the original.
    const badges = postReactionBadges(
      post.id,
      scope.userId,
      post.reactions ?? empty,
    );
    return (
      <span className="post-reactions">
        {Array.from(badges, ([name, badge]) => (
          <Badge
            key={name}
            name={name}
            {...badge}
            scope={scope}
            postId={post.id}
            channelId={post.channelId}
            participantKey={keys.get(name)}
          />
        ))}
      </span>
    );
  }
  const timeline = use(TimelineReactions);
  if (!timeline) return null;
  const write = use(PostReactionWrite);
  // Empty posts still need the first local write and the palette opener.
  if (!post.reactions?.length && !write && !use(PostReactionOverlay))
    return null;
  const scope = use(ReactionDisplay);
  return (
    scope && (
      <ReactionDetails
        scope={scope}
        timeline={timeline}
        write={write}
        post={post}
        surface={surface}
      />
    )
  );
}

function ReactionDetails({
  scope,
  timeline,
  write,
  post,
  surface,
}: Source & {
  scope: BadgeScope;
  timeline: Reactions["timeline"];
  write: ReactionWrite | null;
}) {
  const paletteId = useId();
  const access = timeline.access(post.channelId) ?? unavailableAccess;
  const activities = write?.badges;
  const { badges, rows } = useAcknowledgedReactions(
    scope.userId,
    post,
    access,
    activities,
  );
  const { id, channelId, rootId, type, reactionObservation } = post;
  const shownPost = useMemo<Post>(
    () => ({
      id,
      channelId,
      rootId,
      type,
      reactions: rows,
      reactionObservation,
    }),
    [id, channelId, rootId, type, rows, reactionObservation],
  );
  // Writes reconcile against the latest committed observation even if no
  // participants changed and React skipped the badge render.
  const postForAction = useCommittedCallback(() => shownPost);
  const keys = useMemo(() => participantKeys(rows), [rows]);
  const operation = write?.operation;
  const changes = [...(activities?.values() ?? [])];
  const recovery = changes.find(
    ({ pending, acknowledged }) => !pending && acknowledged?.recovery,
  )?.acknowledged?.recovery;
  const visibleBadges = [
    ...new Set([...badges.keys(), ...(activities?.keys() ?? [])]),
  ].flatMap((name) => {
    const pending = activities?.get(name)?.pending;
    const intent =
      pending &&
      !pending.revoked &&
      !access.archived &&
      access[pending.action] === "allowed"
        ? pending
        : undefined;
    const confirmed = badges.get(name);
    const wasOwn = confirmed?.own ?? false;
    const own = intent ? intent.action === "add" : wasOwn;
    const count = (confirmed?.count ?? 0) - Number(wasOwn) + Number(own);
    const action = intent?.action ?? (own ? "remove" : "add");
    return count
      ? [
          {
            name,
            count,
            own,
            action,
            pending: Boolean(intent),
          },
        ]
      : [];
  });
  const selected = use(PostReactionOverlay);
  const commands = selected ? use(PublishedReactions) : null;
  const checks =
    recovery || operation?.kind === "unconfirmed"
      ? use(ReactionRecovery)
      : null;
  const overlay =
    selected && commands?.overlay?.key === selected.key
      ? commands.overlay
      : null;
  const status =
    operation?.kind === "unconfirmed"
      ? surface === checks?.statusSurface(post, operation.surface)
        ? operation
        : undefined
      : recovery;
  const showStatus =
    status && !access.archived && access[status.receipt.action] === "allowed";
  const paletteOpen =
    overlay?.kind === "palette" && overlay.anchor.id === paletteId;
  return (
    <>
      {!!visibleBadges.length && (
        <div className="post-reactions">
          {visibleBadges.map(({ name, count, own, action, pending }) => (
            <Badge
              key={name}
              name={name}
              count={count}
              own={own}
              scope={scope}
              postId={id}
              channelId={channelId}
              participantKey={keys.get(name)}
              postForAction={postForAction}
              surface={surface}
              action={
                !access.archived && access[action] === "allowed"
                  ? action
                  : undefined
              }
              pending={pending}
              blocked={
                pending || Boolean(operation && operation.kind !== "pending")
              }
            />
          ))}
          {!access.archived && access.add === "allowed" && (
            <button
              type="button"
              id={paletteId}
              className="post-reaction-add"
              data-tooltip={scope.text.add}
              aria-label={scope.text.add}
              aria-haspopup="dialog"
              aria-expanded={paletteOpen}
              data-post-tools-open={paletteOpen || undefined}
              aria-disabled={Boolean(operation) || undefined}
              onClick={(event) => {
                if (!operation)
                  scope.open({
                    kind: "palette",
                    post,
                    surface,
                    anchor: event.currentTarget,
                    keyboard: event.detail === 0,
                  });
              }}
            >
              <ReactionIcon add />
            </button>
          )}
        </div>
      )}
      {showStatus && checks && (
        <div
          className="post-reaction-status"
          data-confirmed={status.kind === "acknowledged" || undefined}
        >
          <span>
            {status.reading
              ? scope.text.checking
              : status.failed
                ? status.failed === "forbidden"
                  ? scope.text.checkRefused
                  : status.kind === "acknowledged"
                    ? scope.text.savedCheckFailed
                    : scope.text.checkFailed
                : status.kind === "acknowledged"
                  ? scope.text.savedWithoutList
                  : scope.text.uncertain(
                      status.receipt.action,
                      status.receipt.emojiName,
                    )}
          </span>
          <button
            type="button"
            aria-busy={status.reading || undefined}
            aria-disabled={
              status.reading || !scope.online(post.channelId) || undefined
            }
            onClick={(event) => {
              if (!status.reading)
                void checks.check({
                  post,
                  surface,
                  anchor: event.currentTarget,
                });
            }}
          >
            {scope.text.check}
          </button>
        </div>
      )}
      {overlay?.kind === "palette" && commands && (
        <ReactionPalette
          scope={commands}
          post={post}
          badges={badges}
          overlay={overlay}
        />
      )}
      {overlay?.kind === "participants" && commands && (
        <ReactionPeople
          scope={commands}
          post={shownPost}
          participantKeys={keys}
          badges={badges}
          overlay={overlay}
        />
      )}
    </>
  );
}

function ReactionPalette({
  scope,
  post,
  badges,
  overlay,
}: {
  scope: Reactions;
  post: Post;
  badges: ReturnType<typeof postReactionBadges>;
  overlay: Extract<NonNullable<Reactions["overlay"]>, { kind: "palette" }>;
}) {
  const lookup = useStandardEmojiLookup();
  const access = scope.getAccess(post.channelId) ?? unavailableAccess;
  const names = useMemo(() => [...badges.keys()], [badges]);
  const [custom, setCustom] = useState<
    readonly Extract<EmojiGridEntry, { kind: "custom" }>[]
  >([]);
  const { customEmojiId } = scope;
  useEffect(() => {
    if (!lookup || !access.online) return;
    let live = true;
    void Promise.all(
      names
        .filter((name) => !lookup(name))
        .map(async (name) => {
          const id = await customEmojiId(name);
          return id ? [{ kind: "custom", name, id } as const] : [];
        }),
    ).then((entries) => {
      if (live) setCustom(entries.flat());
    });
    return () => {
      live = false;
    };
  }, [lookup, names, customEmojiId, access.online]);
  const searchable = useMemo(
    () => custom.filter((entry) => names.includes(entry.name)),
    [custom, names],
  );
  const operation = use(PostReactionWrite)?.operation;
  function details(entry: EmojiGridEntry) {
    const target =
      entry.kind === "standard"
        ? resolveStandardReaction(badges, entry.name, lookup)?.wire
        : entry.name;
    if (!target) return { own: false, unavailable: scope.text.unavailable };
    const badge = badges.get(target);
    const state = {
      own: badge?.own ?? false,
      summary: badge?.own
        ? scope.text.yourReaction
        : badge
          ? scope.text.onPostCount(badge.count)
          : undefined,
    };
    const result = postReactionDecision(badges, target, "toggle", access);
    if (result === "add" || result === "remove") return state;
    const unavailable =
      result === "offline"
        ? scope.text.offline
        : result === "limitReached"
          ? scope.text.limit
          : result === "limitUnknown"
            ? scope.text.limitUnknown
            : scope.text.permission;
    return {
      ...state,
      unavailable,
      summary:
        result === "limitReached"
          ? scope.text.newReactionBlocked
          : state.summary,
    };
  }
  return (
    <ComposerEmojiPicker
      account={scope.account}
      anchor={overlay.anchor}
      keyboard={overlay.keyboard}
      language={scope.language}
      online={access.online}
      close={() => {
        scope.dismiss(overlay.key);
        return false;
      }}
      reaction={{
        title: scope.text.add,
        searchable,
        limit:
          access.uniqueLimit !== undefined && badges.size >= access.uniqueLimit
            ? scope.text.reachedLimit(badges.size, access.uniqueLimit)
            : undefined,
        busy: operation?.kind === "pending",
        issue: overlay.issue,
        waiting:
          overlay.waiting && operation?.kind === "pending"
            ? scope.text.pending
            : undefined,
        details,
        choose: (entry) =>
          void scope.submit({ ...overlay, post }, entry, overlay.key),
      }}
    />
  );
}

function placeRoster(element: HTMLElement, badge: DOMRect) {
  const { width, height } = element.getBoundingClientRect();
  const above = badge.top > height + 16;
  element.style.left = `${Math.max(8, Math.min(badge.left, window.innerWidth - width - 8))}px`;
  element.style.top = `${Math.max(8, Math.min(above ? badge.top - height - 6 : badge.bottom + 6, window.innerHeight - height - 8))}px`;
}

function ReactionPeople({
  scope,
  post,
  participantKeys,
  badges,
  overlay,
}: {
  scope: Reactions;
  post: Post;
  participantKeys: ReadonlyMap<string, string>;
  badges: ReturnType<typeof postReactionBadges>;
  overlay: Extract<NonNullable<Reactions["overlay"]>, { kind: "participants" }>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const key = useId();
  const register = useContext(ComposerEmojiModal);
  const [selected, setSelected] = useState(overlay.name);
  const [profile, setProfile] = useState<string>();
  const scroll = useRef<HTMLDivElement>(null);
  const profileBack = useRef<HTMLButtonElement>(null);
  const selectedTab = useRef<HTMLButtonElement>(null);
  const pressedInDialog = useRef(false);
  const hiddenRoster = useRef<HTMLDivElement>(null);
  const returnTo = useRef<{
    id: string;
    name: string | undefined;
    index: number;
    scroll: number;
  }>(undefined);
  const sourcePane = useRef<HTMLElement | null>(null);
  const names = [...badges.keys()];
  const name = selected && badges.has(selected) ? selected : names[0];
  const authors = authorsFor(scope.account);
  const { ids, person, showUnknown } = useReactionParticipants(scope.display, {
    postId: post.id,
    channelId: post.channelId,
    reactions: post.reactions,
    participantKey: name === undefined ? undefined : participantKeys.get(name),
    name,
    open: true,
    viewingProfile: Boolean(profile),
  });
  const rows = ids.map((id) => ({ id, person: person(id) }));
  const participants = rows
    .filter(({ person }) => person !== undefined)
    .sort(
      (a, b) => Number(b.id === scope.userId) - Number(a.id === scope.userId),
    );
  const { anchor } = overlay;
  const { account, dismiss } = scope;
  const unknown = rows.filter(
    ({ id, person }) => person === undefined && showUnknown(id),
  ).length;
  function findSource() {
    const article = sourcePane.current?.querySelector<HTMLElement>(
      `article[data-post-id="${CSS.escape(post.id)}"]`,
    );
    const reaction = anchor.dataset.reactionName;
    const control = reaction
      ? article?.querySelector<HTMLElement>(
          `button[data-reaction-name="${CSS.escape(reaction)}"]`,
        )
      : undefined;
    return (
      (anchor.isConnected && anchor.tabIndex >= 0 ? anchor : undefined) ??
      control ??
      article?.querySelector<HTMLElement>(".timeline-post-actions") ??
      article
    );
  }
  const close = (restore = true) => {
    dialog.current?.close();
    dismiss(overlay.key);
    if (!restore || !scope.isCurrent()) return;
    const target = findSource();
    if (target?.isConnected) target.focus({ preventScroll: true });
  };
  const revoke = useEffectEvent(() => close(false));
  const release = useEffectEvent(() => dismiss(overlay.key));
  const source = useEffectEvent(() =>
    anchor.isConnected ? anchor : findSource(),
  );
  const reflow = useEffectEvent(() => {
    const element = dialog.current;
    if (!element) return;
    const bounds = (source() ?? anchor).getBoundingClientRect();
    const roster = hiddenRoster.current;
    const visit = returnTo.current;
    if (profile && roster && visit) {
      // A replacement row can receive focus on Back, but it belongs to
      // someone else. Keep the original profile next to the badge instead.
      placeRoster(roster, bounds);
      const row = participantTarget(visit, "anchor");
      placeProfileCard(element, row?.getBoundingClientRect() ?? bounds);
      return;
    }
    element.removeAttribute("data-profile-compact");
    element.removeAttribute("data-profile-tiny");
    element.style.removeProperty("width");
    element.style.removeProperty("max-height");
    if (profile || prefersActionSheet()) {
      element.style.removeProperty("left");
      element.style.removeProperty("top");
      return;
    }
    placeRoster(element, bounds);
  });
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element || account.lifetime.aborted) return;
    sourcePane.current = anchor.closest<HTMLElement>(
      ".timeline-scroll, .thread-feed",
    );
    if (anchor instanceof HTMLButtonElement)
      anchor.focus({ preventScroll: true });
    register?.(element);
    element.showModal();
    const size = new ResizeObserver(reflow);
    size.observe(element);
    const stop = observeProfilePosition(reflow, source);
    account.lifetime.addEventListener("abort", revoke, { once: true });
    return () => {
      size.disconnect();
      element.close();
      register?.(null);
      stop();
      account.lifetime.removeEventListener("abort", revoke);
      queueMicrotask(() => {
        if (!element.isConnected) release();
      });
    };
  }, [account, anchor, register]);
  function participantTarget(
    visit: typeof returnTo.current,
    purpose: "anchor" | "focus",
  ) {
    if (!visit || visit.name !== name)
      return purpose === "focus" ? selectedTab.current : null;
    const list = scroll.current;
    if (!list) return null;
    list.scrollTop = visit.scroll;
    const rows = Array.from(
      list.querySelectorAll<HTMLElement>("[data-reactor]"),
    );
    const selected = rows.find((row) => row.dataset.reactor === visit.id);
    if (selected || purpose === "anchor") return selected;
    return rows[Math.min(visit.index, rows.length - 1)] ?? selectedTab.current;
  }
  const restoreRoster = useEffectEvent(() => {
    const visit = returnTo.current;
    returnTo.current = undefined;
    participantTarget(visit, "focus")?.focus({ preventScroll: true });
  });
  // A membership update can move the selected row even when both boxes
  // keep their size. Measure the committed list without moving focus.
  useLayoutEffect(() => {
    reflow();
  });
  useLayoutEffect(() => {
    if (!profile) {
      restoreRoster();
      return;
    }
    profileBack.current?.focus({ preventScroll: true });
    const roster = hiddenRoster.current;
    if (!roster) return;
    const observer = new ResizeObserver(reflow);
    observer.observe(roster);
    return () => observer.disconnect();
  }, [profile]);
  const emptyRoster = !profile && names.length === 0;
  const dismissEmpty = useEffectEvent(() => close());
  useLayoutEffect(() => {
    if (emptyRoster) dismissEmpty();
  }, [emptyRoster]);

  function back() {
    if (!profile || !names.length) close();
    else setProfile(undefined);
  }
  function showProfile(id: string, index: number) {
    if (authors.isDenied(id)) return;
    returnTo.current = {
      id,
      index,
      name,
      scroll: scroll.current?.scrollTop ?? 0,
    };
    setProfile(id);
  }
  function select(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const next = {
      ArrowRight: (index + 1) % names.length,
      ArrowLeft: (index + names.length - 1) % names.length,
      Home: 0,
      End: names.length - 1,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    setSelected(names[next]);
    dialog.current
      ?.querySelectorAll<HTMLButtonElement>('[role="tab"]')
      [next]?.focus({ preventScroll: true });
  }
  const roster = (
    <>
      <header className="post-reaction-people-heading">
        <h2>{scope.text.participants}</h2>
        <button
          type="button"
          aria-label={scope.text.close}
          onClick={() => close()}
        >
          ×
        </button>
      </header>
      <div
        className="post-reaction-people-tabs"
        role="tablist"
        aria-label={scope.text.emojiTabs}
      >
        {[...badges].map(([emoji, badge], index) => (
          <button
            type="button"
            key={emoji}
            role="tab"
            id={`${key}-${index}`}
            aria-controls={key}
            aria-selected={emoji === name}
            tabIndex={emoji === name ? 0 : -1}
            ref={emoji === name ? selectedTab : undefined}
            data-own={badge.own || undefined}
            aria-label={`:${emoji}: (${badge.count})`}
            onKeyDown={(event) => select(event, index)}
            onClick={() => setSelected(emoji)}
          >
            <ReactionFace scope={scope} name={emoji} />
            <b>{badge.count}</b>
          </button>
        ))}
      </div>
      <div
        role="tabpanel"
        className="post-reaction-people-rows"
        ref={scroll}
        id={key}
        aria-labelledby={`${key}-${names.indexOf(name)}`}
      >
        <p className="post-reaction-current-name">:{name}:</p>
        <ul>
          {participants.map(({ id, person }, index) => {
            if (!person)
              return (
                <li
                  key={id}
                  className="post-reaction-person-unavailable"
                  data-reactor={id}
                  tabIndex={-1}
                >
                  <span className="timeline-avatar" aria-hidden="true" />
                  <strong>{scope.text.unavailableProfile}</strong>
                </li>
              );
            const { name, username, initial, profile } = person;
            return (
              <li key={id}>
                <button
                  type="button"
                  data-reactor={id}
                  aria-label={username ? `${name} @${username}` : name}
                  onClick={() => showProfile(id, index)}
                >
                  <span className="timeline-avatar" aria-hidden="true">
                    <ProfileAvatar profile={profile}>
                      {firstGrapheme(initial ?? name)}
                    </ProfileAvatar>
                  </span>
                  <span>
                    <strong>{name}</strong>
                    {username && <small>@{username}</small>}
                  </span>
                </button>
              </li>
            );
          })}
          {unknown > 0 && (
            <li>
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                width="30"
                height="24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
              >
                <path d="M5 7a4 4 0 1 0 8 0a4 4 0 1 0 -8 0m-2 14v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v2M16 3a4 4 0 0 1 0 8m5 10v-2a4 4 0 0 0-3-4" />
              </svg>
              <span>
                <strong>{scope.text.others(unknown)}</strong>
                <small>{scope.text.unknownProfiles}</small>
              </span>
            </li>
          )}
        </ul>
      </div>
    </>
  );
  return createPortal(
    <>
      {profile && !isMobile && (
        <div
          className="window-dialog post-reaction-people"
          ref={hiddenRoster}
          aria-hidden="true"
          inert
        >
          {roster}
        </div>
      )}
      <WindowDialog
        presentation={profile ? "task" : "actions"}
        data-profile-anchor={(Boolean(profile) && !isMobile) || undefined}
        ref={dialog}
        className={
          profile
            ? "window-form profile-card-dialog profile-card-dialog--with-back reaction-profile-dialog"
            : "post-reaction-people"
        }
        aria-label={profile ? scope.text.profile : scope.text.participants}
        onBackdropDismiss={() => close()}
        onPointerDownCapture={() => {
          pressedInDialog.current = true;
        }}
        onClickCapture={(event) => {
          // The touch that opened the list may release over a new control.
          if (event.detail === 0 || pressedInDialog.current) return;
          event.preventDefault();
          event.stopPropagation();
        }}
        onCancel={(event) => {
          event.preventDefault();
          back();
        }}
      >
        {profile ? (
          <>
            <div className="profile-card-controls">
              <button
                type="button"
                ref={profileBack}
                className="window-form-close"
                aria-label={scope.text.back}
                onClick={back}
              >
                <svg
                  aria-hidden="true"
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.7"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M19 12H5m7-7-7 7 7 7" />
                </svg>
              </button>
              <button
                type="button"
                className="window-form-close"
                aria-label={scope.text.close}
                onClick={() => close()}
              >
                <svg
                  aria-hidden="true"
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.7"
                  strokeLinecap="round"
                >
                  <path d="m6 6 12 12M18 6 6 18" />
                </svg>
              </button>
            </div>
            <ReactionParticipantProfile
              key={profile}
              account={scope.account}
              userId={scope.userId}
              language={scope.language}
              id={profile}
              online={scope.getAccess(post.channelId)?.online === true}
              destination={{
                ...scope.profileDestination,
                choose: (room) => scope.profileDestination.choose(room, anchor),
              }}
              dismiss={() => close(false)}
              revoke={() => close(false)}
            />
          </>
        ) : (
          roster
        )}
      </WindowDialog>
    </>,
    document.body,
  );
}
