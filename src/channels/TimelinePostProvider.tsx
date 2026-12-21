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
  ReactionRecovery,
  TimelineReactions,
} from "./use-published-reactions.ts";

type Actions = NonNullable<ContextType<typeof PostActionScope>>;
type Revisions = Pick<
  NonNullable<ContextType<typeof OwnPublishedPost>>,
  "inlineEdit" | "readings" | "verifications"
>;

type Panel = { key: object; paletteId?: string };

function panelOwner(surface: PostSurface, postId: string) {
  return `${surface}:${postId}`;
}

// Menus belong to a button, reaction dialogs to a post in one of the panes.
// Only notify the previous and next owners when the committed selection changes.
function activeTool<T>() {
  let active: { owner: string; value: T } | null = null;
  const listeners = new Map<string, Set<() => void>>();
  function notify(owner: string) {
    for (const listener of listeners.get(owner) ?? []) listener();
  }
  return {
    publish(next: typeof active) {
      const previous = active?.owner;
      active = next;
      if (previous && previous !== active?.owner) notify(previous);
      if (active) notify(active.owner);
    },
    row(owner: string) {
      return {
        snapshot: () => (active?.owner === owner ? active.value : null),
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

export function usePostTool<T>(
  tools: ReturnType<typeof activeTool<T>>,
  owner: string,
) {
  const row = useMemo(() => tools.row(owner), [tools, owner]);
  return useSyncExternalStore(row.subscribe, row.snapshot);
}

export const PostReactionOverlay = createContext<Panel | null>(null);

export function PostReactionPanel({
  panels,
  postId,
  surface,
  children,
}: {
  panels: ReturnType<typeof activeTool<Panel>>;
  postId: string;
  surface: PostSurface;
  children: ReactNode;
}) {
  const panel = usePostTool(panels, panelOwner(surface, postId));
  return <PostReactionOverlay value={panel}>{children}</PostReactionOverlay>;
}

export const TimelineRowState = createContext<{
  userId: string;
  cardCommands: Actions["cardCommands"];
  revisions: Revisions | null;
  reactions?: ReturnType<typeof activeTool<Panel>>;
} | null>(null);

export type PostButtonActions = Pick<
  Actions,
  "account" | "online" | "open" | "save" | "text"
> & { menus: ReturnType<typeof activeTool<HTMLButtonElement>> };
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
  const [panels] = useState(activeTool<Panel>);
  const [menus] = useState(activeTool<HTMLButtonElement>);
  const { userId, cardCommands, account, online, open, save, text, anchor } =
    value;
  const reactionRows = reactions ? panels : undefined;
  const overlay = reactions?.overlay;
  const owner = overlay && panelOwner(overlay.surface, overlay.post.id);
  const key = overlay?.key;
  const paletteId = overlay?.kind === "palette" ? overlay.anchor.id : undefined;
  useLayoutEffect(() => {
    panels.publish(owner && key ? { owner, value: { key, paletteId } } : null);
  }, [panels, owner, key, paletteId]);
  useLayoutEffect(() => {
    menus.publish(anchor ? { owner: anchor.id, value: anchor } : null);
  }, [menus, anchor]);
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
    () => ({ account, online, open, save, text, menus }),
    [account, online, open, save, text, menus],
  );
  return (
    <PostActionScope value={value}>
      <TimelineRowState value={row}>
        <PostButtons value={buttons}>
          <TimelineReactions value={reactions?.timeline ?? null}>
            <ReactionDisplay value={reactions?.display ?? null}>
              <ReactionRecovery value={reactions?.recovery ?? null}>
                {children}
              </ReactionRecovery>
            </ReactionDisplay>
          </TimelineReactions>
        </PostButtons>
      </TimelineRowState>
    </PostActionScope>
  );
}
