import {
  type ContextType,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  useContext,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import type { LocalPost } from "../mattermost/local-history.ts";
import {
  ComposerEmojiPicker,
  ServerEmojiFace,
} from "./ComposerEmojiPicker.tsx";
import { composerEmojiHistory } from "./composer-emoji-history.ts";
import { DisplayPreferences } from "./display-preferences.ts";
import { ComposerEmojiModal } from "./EmojiPaletteDialog.tsx";
import type { EmojiGridEntry } from "./emoji-grid-layout.ts";
import {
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
import type { PostSurface } from "./use-own-published-post.ts";
import { PublishedReactions } from "./use-published-reactions.ts";
import "./published-post-reactions.css";

type Reactions = NonNullable<ContextType<typeof PublishedReactions>>;
type Post = Pick<
  LocalPost,
  "id" | "channelId" | "rootId" | "type" | "reactions"
>;
type Source = { post: Post; surface: PostSurface };
const empty: NonNullable<Post["reactions"]> = [];
const participantLists = {
  en: new Intl.ListFormat("en"),
  ru: new Intl.ListFormat("ru"),
};
const unavailableAccess = {
  online: false,
  archived: true,
  add: "unknown",
  remove: "unknown",
} as const;

function useReactionScope(post: Post) {
  const scope = useContext(PublishedReactions);
  return post.type.startsWith("system_") || post.type === "burn_on_read"
    ? null
    : scope;
}

function ReactionIcon({ add = false }: { add?: boolean }) {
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
  scope: Reactions;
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

export function PostReactionToolbar({
  post,
  surface,
  menuAnchor,
  dismiss,
}: Source & {
  menuAnchor?: HTMLButtonElement;
  dismiss?: () => void;
}) {
  const scope = useReactionScope(post);
  return scope ? (
    <ReactionToolbar
      scope={scope}
      post={post}
      surface={surface}
      menuAnchor={menuAnchor}
      dismiss={dismiss}
    />
  ) : null;
}
function ReactionToolbar({
  scope,
  post,
  surface,
  menuAnchor,
  dismiss,
}: Source & {
  scope: Reactions;
  menuAnchor?: HTMLButtonElement;
  dismiss?: () => void;
}) {
  const paletteId = useId();
  const paletteOpen =
    scope.overlay?.kind === "palette" && scope.overlay.anchor.id === paletteId;
  const history = composerEmojiHistory(scope.account);
  const recent = useSyncExternalStore(history.subscribe, history.getSnapshot);
  const standard = useStandardEmojiLookup();
  const showQuick =
    useContext(DisplayPreferences)?.oneClickReactionsEnabled === true;
  const access = scope.getAccess(post.channelId);
  const blocked = scope.operation(post.id);
  const badges = postReactionBadges(
    post.id,
    scope.userId,
    post.reactions ?? empty,
  );
  if (
    !access ||
    access.archived ||
    (access.add !== "allowed" && access.remove !== "allowed")
  )
    return null;
  const allowPalette = access.add === "allowed";
  const quick = showQuick
    ? recent.slice(0, 3).flatMap((entry) => {
        const target =
          entry.kind === "standard"
            ? resolveStandardReaction(badges, entry.name, standard)?.wire
            : entry.name;
        return target
          ? [{ entry, mine: Boolean(badges.get(target)?.own) }]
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
      {quick.map(({ entry, mine }) => {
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
            aria-busy={blocked?.kind === "pending" || undefined}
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
                post.reactions === undefined ? "toggle" : action,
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
          data-reaction-palette-open={paletteOpen || undefined}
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
}

export function PostReactionPeopleAction({
  post,
  surface,
  anchor,
  dismiss,
}: Source & { anchor: HTMLButtonElement; dismiss: () => void }) {
  const scope = useReactionScope(post);
  if (!scope || !post.reactions?.length) return null;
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

function Badge({
  scope,
  post,
  surface,
  name,
  count,
  own,
  interactive,
  blocked,
}: Source & {
  scope: Reactions;
  name: string;
  count: number;
  own: boolean;
  interactive: boolean;
  blocked: boolean;
}) {
  const touch = useRef<{ x: number; y: number; timer: number }>(undefined);
  const consumed = useRef(false);
  const node = useRef<HTMLButtonElement>(null);
  const current = useRef(scope.isCurrent);
  const names = [
    ...(own ? [scope.text.you] : []),
    ...(post.reactions ?? empty)
      .filter((row) => row.emojiName === name && row.userId !== scope.userId)
      .flatMap((row) => scope.participant(row.userId)?.name ?? []),
  ];
  const otherCount = count - names.length;
  const people = [
    ...names,
    ...(otherCount ? [scope.text.others(otherCount)] : []),
  ].join(", ");
  const label = scope.text.reaction(name, count, people);
  const visibleNames = names.slice(0, 3);
  const remaining = count - visibleNames.length;
  const participantHint = !visibleNames.length
    ? scope.text.participantCount(count)
    : remaining > 0
      ? `${visibleNames.join(", ")} ${scope.text.andOthers(remaining)}`
      : participantLists[scope.language].format(visibleNames);

  function clearHold() {
    window.clearTimeout(touch.current?.timer);
    touch.current = undefined;
  }
  useEffect(() => () => window.clearTimeout(touch.current?.timer), []);
  useLayoutEffect(() => {
    current.current = scope.isCurrent;
  }, [scope.isCurrent]);
  useLayoutEffect(() => {
    const button = node.current;
    const row = button?.closest("article");
    return () => {
      if (!row || !button || document.activeElement !== button) return;
      const ownsRow = current.current;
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
  }, []);

  function participants(anchor: HTMLElement) {
    scope.open({ kind: "participants", post, surface, anchor, name });
  }
  function pointerDown(event: PointerEvent<HTMLElement>) {
    clearHold();
    consumed.current = false;
    if (event.pointerType !== "touch" || !event.isPrimary) return;
    const { clientX: x, clientY: y, currentTarget } = event;
    touch.current = {
      x,
      y,
      timer: window.setTimeout(() => {
        consumed.current = true;
        participants(currentTarget);
      }, 350),
    };
  }
  const handlers = {
    onPointerDown: pointerDown,
    onPointerMove(event: PointerEvent<HTMLElement>) {
      const press = touch.current;
      if (
        press &&
        Math.hypot(event.clientX - press.x, event.clientY - press.y) > 8
      )
        clearHold();
    },
    onPointerUp: clearHold,
    onPointerCancel: clearHold,
    onContextMenu(event: MouseEvent<HTMLElement>) {
      event.preventDefault();
      if (!consumed.current) participants(event.currentTarget);
    },
    onKeyDown(event: KeyboardEvent<HTMLElement>) {
      if (event.shiftKey && event.key === "F10") {
        event.preventDefault();
        event.stopPropagation();
        participants(event.currentTarget);
      } else if (
        (blocked || event.repeat) &&
        (event.key === " " || event.key === "Enter")
      ) {
        event.preventDefault();
      }
    },
  };
  const inside = (
    <>
      <ReactionFace scope={scope} name={name} badge />
      {count}
    </>
  );
  return interactive ? (
    <button
      {...handlers}
      ref={node}
      type="button"
      className="post-reaction"
      data-reaction-name={name}
      aria-keyshortcuts="Shift+F10"
      aria-label={label}
      data-tooltip={participantHint}
      aria-pressed={own}
      aria-disabled={blocked || undefined}
      aria-busy={scope.operation(post.id)?.kind === "pending" || undefined}
      onClick={(event) => {
        if (!blocked && !consumed.current)
          void scope.submit(
            { post, surface, anchor: event.currentTarget },
            name,
            undefined,
            own ? "remove" : "add",
          );
        consumed.current = false;
      }}
    >
      {inside}
    </button>
  ) : (
    <span
      {...handlers}
      role="img"
      className="post-reaction"
      data-own={own || undefined}
      aria-keyshortcuts="Shift+F10"
      aria-label={label}
      data-tooltip={participantHint}
    >
      {inside}
    </span>
  );
}

export function PublishedPostReactions({ post, surface }: Source) {
  const scope = useReactionScope(post);
  if (!scope) return null;
  return <ReactionDetails scope={scope} post={post} surface={surface} />;
}

function ReactionDetails({
  scope,
  post,
  surface,
}: Source & { scope: Reactions }) {
  const paletteId = useId();
  const access = scope.getAccess(post.channelId) ?? unavailableAccess;
  const badges = postReactionBadges(
    post.id,
    scope.userId,
    post.reactions ?? empty,
  );
  const operation = scope.operation(post.id);
  const showStatus =
    operation?.kind === "unconfirmed" && surface === scope.statusSurface(post);
  const overlay =
    scope.overlay?.post.id === post.id && scope.overlay.surface === surface
      ? scope.overlay
      : null;
  const paletteOpen =
    overlay?.kind === "palette" && overlay.anchor.id === paletteId;
  return (
    <>
      {!!badges.size && (
        <div className="post-reactions">
          {[...badges].map(([name, { count, own }]) => (
            <Badge
              key={name}
              name={name}
              count={count}
              own={own}
              scope={scope}
              post={post}
              surface={surface}
              interactive={
                !access.archived && access[own ? "remove" : "add"] === "allowed"
              }
              blocked={Boolean(operation)}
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
              data-reaction-palette-open={paletteOpen || undefined}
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
      {showStatus && (
        <div className="post-reaction-status">
          <span>
            {operation.reading
              ? scope.text.checking
              : operation.failed
                ? operation.failed === "forbidden"
                  ? scope.text.checkRefused
                  : scope.text.checkFailed
                : scope.text.uncertain(
                    operation.receipt.action,
                    operation.receipt.emojiName,
                  )}
          </span>
          <button
            type="button"
            aria-disabled={operation.reading || !access.online || undefined}
            onClick={(event) => {
              if (!operation.reading)
                void scope.check({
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
      {overlay?.kind === "palette" && (
        <ReactionPalette scope={scope} post={post} overlay={overlay} />
      )}
      {overlay?.kind === "participants" && (
        <ReactionPeople scope={scope} post={post} overlay={overlay} />
      )}
    </>
  );
}

function ReactionPalette({
  scope,
  post,
  overlay,
}: {
  scope: Reactions;
  post: Post;
  overlay: Extract<NonNullable<Reactions["overlay"]>, { kind: "palette" }>;
}) {
  const lookup = useStandardEmojiLookup();
  const names = useMemo(
    () => [
      ...postReactionBadges(
        post.id,
        scope.userId,
        post.reactions ?? empty,
      ).keys(),
    ],
    [post.id, post.reactions, scope.userId],
  );
  const [custom, setCustom] = useState<readonly EmojiGridEntry[]>([]);
  const { customEmojiId } = scope;
  const access = scope.getAccess(post.channelId) ?? unavailableAccess;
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
  const onPost = [
    ...names.flatMap<EmojiGridEntry>((name) => {
      const glyph = lookup?.(name)?.glyph;
      return glyph ? [{ kind: "standard", name, glyph, aliases: [] }] : [];
    }),
    ...custom.filter((entry) => names.includes(entry.name)),
  ];
  const badges = postReactionBadges(
    post.id,
    scope.userId,
    post.reactions ?? empty,
  );
  const operation = scope.operation(post.id);
  const noChange = (entry: EmojiGridEntry, exact: boolean) => {
    const target =
      entry.kind === "standard" && !exact
        ? resolveStandardReaction(badges, entry.name, lookup)?.wire
        : entry.name;
    if (!target) return scope.text.unavailable;
    const result = postReactionDecision(badges, target, "toggle", access);
    if (result === "add" || result === "remove") return undefined;
    if (result === "offline") return scope.text.offline;
    if (result === "limitReached") return scope.text.limit;
    if (result === "limitUnknown") return scope.text.limitUnknown;
    return scope.text.permission;
  };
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
        onPostTitle: scope.text.onPost,
        entries: onPost,
        busy: operation?.kind === "pending",
        issue: overlay.issue,
        waiting:
          overlay.waiting && operation?.kind === "pending"
            ? scope.text.pending
            : undefined,
        unavailable: noChange,
        choose: (entry, exact) =>
          void scope.submit(
            { ...overlay, post },
            exact ? entry.name : entry,
            overlay.key,
          ),
      }}
    />
  );
}

function ReactionPeople({
  scope,
  post,
  overlay,
}: {
  scope: Reactions;
  post: Post;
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
  const returnTo = useRef<{
    id: string;
    name: string | undefined;
    index: number;
    scroll: number;
  }>(undefined);
  const sourcePane = useRef<HTMLElement | null>(null);
  const badges = postReactionBadges(
    post.id,
    scope.userId,
    post.reactions ?? empty,
  );
  const names = [...badges.keys()];
  const name = selected && badges.has(selected) ? selected : names[0];
  const rows = (post.reactions ?? empty).filter(
    (row) => row.emojiName === name,
  );
  const known = rows
    .flatMap((row) => {
      const person = scope.participant(row.userId);
      return person ? [{ id: row.userId, ...person }] : [];
    })
    .sort(
      (a, b) => Number(b.id === scope.userId) - Number(a.id === scope.userId),
    );
  const { anchor } = overlay;
  const { account, dismiss } = scope;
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
  const reflow = useEffectEvent(() => {
    const element = dialog.current;
    if (!element) return;
    if (profile || window.innerWidth <= 740) {
      element.style.removeProperty("left");
      element.style.removeProperty("top");
      return;
    }
    const bounds = (
      anchor.isConnected ? anchor : (findSource() ?? anchor)
    ).getBoundingClientRect();
    const width = element.offsetWidth;
    const height = element.offsetHeight;
    const above = bounds.top > height + 16;
    element.style.left = `${Math.max(8, Math.min(bounds.left, window.innerWidth - width - 8))}px`;
    element.style.top = `${Math.max(8, Math.min(above ? bounds.top - height - 6 : bounds.bottom + 6, window.innerHeight - height - 8))}px`;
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
    window.addEventListener("resize", reflow);
    account.lifetime.addEventListener("abort", revoke, { once: true });
    return () => {
      element.close();
      register?.(null);
      window.removeEventListener("resize", reflow);
      account.lifetime.removeEventListener("abort", revoke);
      queueMicrotask(() => {
        if (!element.isConnected) release();
      });
    };
  }, [account, anchor, register]);
  const restoreRoster = useEffectEvent(() => {
    const visit = returnTo.current;
    returnTo.current = undefined;
    if (visit && name === visit.name) {
      const rows = Array.from(
        dialog.current?.querySelectorAll<HTMLButtonElement>("[data-reactor]") ??
          [],
      );
      const target =
        rows.find((row) => row.dataset.reactor === visit.id) ??
        rows[Math.min(visit.index, rows.length - 1)] ??
        selectedTab.current;
      if (scroll.current) scroll.current.scrollTop = visit.scroll;
      target?.focus({ preventScroll: true });
    } else selectedTab.current?.focus({ preventScroll: true });
  });
  useLayoutEffect(() => {
    reflow();
    if (profile) profileBack.current?.focus({ preventScroll: true });
    else restoreRoster();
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
  return createPortal(
    <dialog
      ref={dialog}
      className={
        profile
          ? "directory-join-dialog reaction-profile-dialog"
          : "post-reaction-people"
      }
      aria-label={profile ? scope.text.profile : scope.text.participants}
      onCancel={(event) => {
        event.preventDefault();
        back();
      }}
    >
      <header className={profile ? undefined : "post-reaction-people-heading"}>
        {profile && (
          <button
            type="button"
            ref={profileBack}
            className="directory-join-close"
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
        )}
        <h2>{profile ? scope.text.profile : scope.text.participants}</h2>
        <button
          type="button"
          className={profile ? "directory-join-close" : undefined}
          aria-label={scope.text.close}
          onClick={() => close()}
        >
          {profile ? (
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
          ) : (
            "×"
          )}
        </button>
      </header>
      {profile ? (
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
      ) : (
        <>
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
              {known.map(({ id, name, username, initial }, index) => (
                <li key={id}>
                  <button
                    type="button"
                    data-reactor={id}
                    aria-label={username ? `${name} @${username}` : name}
                    onClick={() => showProfile(id, index)}
                  >
                    <span className="timeline-avatar" aria-hidden="true">
                      {firstGrapheme(initial ?? name)}
                    </span>
                    <span>
                      <strong>{name}</strong>
                      {username && <small>@{username}</small>}
                    </span>
                  </button>
                </li>
              ))}
              {rows.length > known.length && (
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
                    <strong>
                      {scope.text.others(rows.length - known.length)}
                    </strong>
                    <small>{scope.text.unknownProfiles}</small>
                  </span>
                </li>
              )}
            </ul>
          </div>
        </>
      )}
    </dialog>,
    document.body,
  );
}
