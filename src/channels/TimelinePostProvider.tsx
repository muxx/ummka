import {
  type ContextType,
  createContext,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { PostActionScope } from "./post-action-scope.ts";
import {
  OwnPublishedPost,
  type PostSurface,
} from "./use-own-published-post.ts";
import {
  PublishedReactions,
  ReactionDisplay,
  TimelineReactions,
} from "./use-published-reactions.ts";

type Actions = NonNullable<ContextType<typeof PostActionScope>>;
type Revisions = Pick<
  NonNullable<ContextType<typeof OwnPublishedPost>>,
  "inlineEdit" | "readings" | "verifications"
>;

type Overlay = NonNullable<ContextType<typeof PublishedReactions>>["overlay"];

type Panel = { owner: string; key: object; paletteId?: string };

function panelOwner(surface: PostSurface, postId: string) {
  return `${surface}:${postId}`;
}

// The same post may be mounted in both panes. Route only the opener state.
// The dialog itself reads live commands, progress and errors from PublishedReactions.
function reactionPanels() {
  let active: Panel | null = null;
  const listeners = new Map<string, Set<() => void>>();
  function notify(owner: string) {
    for (const listener of listeners.get(owner) ?? []) listener();
  }
  return {
    publish(overlay: Overlay) {
      if (active?.key === overlay?.key) return;
      const previous = active?.owner;
      active = overlay && {
        owner: panelOwner(overlay.surface, overlay.post.id),
        key: overlay.key,
        paletteId: overlay.kind === "palette" ? overlay.anchor.id : undefined,
      };
      if (previous && previous !== active?.owner) notify(previous);
      if (active) notify(active.owner);
    },
    row(owner: string) {
      return {
        snapshot: () => (active?.owner === owner ? active : null),
        subscribe(notify: () => void) {
          const group = listeners.get(owner) ?? new Set<() => void>();
          group.add(notify);
          listeners.set(owner, group);
          return () => {
            group.delete(notify);
            if (!group.size) listeners.delete(owner);
          };
        },
      };
    },
  };
}

export const PostReactionOverlay = createContext<Panel | null>(null);

export function PostReactionPanel({
  panels,
  postId,
  surface,
  children,
}: {
  panels: ReturnType<typeof reactionPanels>;
  postId: string;
  surface: PostSurface;
  children: ReactNode;
}) {
  const row = useMemo(
    () => panels.row(panelOwner(surface, postId)),
    [panels, surface, postId],
  );
  const panel = useSyncExternalStore(row.subscribe, row.snapshot);
  return <PostReactionOverlay value={panel}>{children}</PostReactionOverlay>;
}

export const TimelineRowState = createContext<{
  userId: string;
  cardCommands: Actions["cardCommands"];
  revisions: Revisions | null;
  reactions?: ReturnType<typeof reactionPanels>;
} | null>(null);

export type PostButtonActions = Pick<
  Actions,
  "account" | "online" | "open" | "save" | "text" | "anchor"
>;
export const PostButtons = createContext<PostButtonActions | null>(null);

// The open dialog reads the full scope, including the thread's unread action.
// Closed rows only need the controls that are visible before opening a menu.
export function TimelinePostProvider({
  value,
  children,
}: {
  value: Actions;
  children: ReactNode;
}) {
  const own = useContext(OwnPublishedPost);
  const reactions = useContext(PublishedReactions);
  const inlineEdit = own?.inlineEdit ?? null;
  const readings = own?.readings;
  const verifications = own?.verifications;
  const [panels] = useState(reactionPanels);
  const overlay = reactions?.overlay ?? null;
  useLayoutEffect(() => panels.publish(overlay), [panels, overlay]);
  const reactionRows = reactions ? panels : undefined;
  const { userId, cardCommands, account, online, open, save, text, anchor } =
    value;
  const row = useMemo(
    () => ({
      userId,
      cardCommands,
      revisions:
        readings && verifications
          ? { inlineEdit, readings, verifications }
          : null,
      reactions: reactionRows,
    }),
    [userId, cardCommands, inlineEdit, readings, verifications, reactionRows],
  );
  const buttons = useMemo(
    () => ({ account, online, open, save, text, anchor }),
    [account, online, open, save, text, anchor],
  );
  return (
    <PostActionScope value={value}>
      <TimelineRowState value={row}>
        <PostButtons value={buttons}>
          <TimelineReactions value={reactions?.timeline ?? null}>
            <ReactionDisplay value={reactions?.display ?? null}>
              {children}
            </ReactionDisplay>
          </TimelineReactions>
        </PostButtons>
      </TimelineRowState>
    </PostActionScope>
  );
}
