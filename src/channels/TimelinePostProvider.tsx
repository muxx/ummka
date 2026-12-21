import {
  type ContextType,
  createContext,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";
import { PostActionScope } from "./post-action-scope.ts";
import { postValues, usePostValue } from "./post-values.ts";
import { useCommittedCallback } from "./use-committed-callback.ts";
import {
  OwnPublishedPost,
  type PostSurface,
} from "./use-own-published-post.ts";
import {
  PublishedReactions,
  ReactionDisplay,
  ReactionRecovery,
  type ReactionWrite,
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
  const values = postValues<T>();
  let previous: string | undefined;
  return {
    row: values.row,
    publish(next: { owner: string; value: T } | null) {
      if (previous && previous !== next?.owner) values.set(previous, null);
      if (next) values.set(next.owner, next.value);
      previous = next?.owner;
    },
  };
}

export const PostReactionWrite = createContext<ReactionWrite | null>(null);
export const PostReactionOverlay = createContext<Panel | null>(null);

type Panels = {
  dialogs: ReturnType<typeof activeTool<Panel>>;
  writes: ReturnType<typeof postValues<ReactionWrite>>;
};

export function PostReactionPanel({
  panels,
  postId,
  surface,
  children,
}: {
  panels: Panels;
  postId: string;
  surface: PostSurface;
  children: ReactNode;
}) {
  const panel = usePostValue(panels.dialogs, panelOwner(surface, postId));
  const write = usePostValue(panels.writes, postId);
  return (
    <PostReactionOverlay value={panel}>
      <PostReactionWrite value={write}>{children}</PostReactionWrite>
    </PostReactionOverlay>
  );
}

export const TimelineRowState = createContext<{
  userId: string;
  cardCommands: Actions["cardCommands"];
  revisions: Revisions | null;
  reactions?: Panels;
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
  const { userId, cardCommands, account, online, text, anchor } = value;
  // Only direct button events follow the current route. An open menu
  // keeps the original scope for deferred commands and focus restoration.
  const open = useCommittedCallback(value.open);
  const save = useCommittedCallback(value.save);
  const writes = reactions?.writes;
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
      reactions: writes ? { dialogs: panels, writes } : undefined,
    }),
    [userId, cardCommands, inlineEdit, readings, verifications, panels, writes],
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
