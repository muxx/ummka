import {
  type ContextType,
  createContext,
  type ReactNode,
  useContext,
  useMemo,
} from "react";
import { PostActionScope } from "./post-action-scope.ts";
import { OwnPublishedPost } from "./use-own-published-post.ts";
import {
  PublishedReactions,
  ReactionParticipantFallback,
  TimelineReactions,
} from "./use-published-reactions.ts";

type Actions = NonNullable<ContextType<typeof PostActionScope>>;
type Revisions = Pick<
  NonNullable<ContextType<typeof OwnPublishedPost>>,
  "inlineEdit" | "readings" | "verifications"
>;

export const TimelineRowState = createContext<{
  userId: string;
  cardCommands: Actions["cardCommands"];
  revisions: Revisions | null;
  reactions: boolean;
} | null>(null);

export type PostButtonActions = Pick<
  Actions,
  "account" | "online" | "open" | "save" | "text" | "anchor"
>;
export const PostButtons = createContext<
  (PostButtonActions & { paletteId?: string }) | null
>(null);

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
  const enabled = Boolean(reactions);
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
      reactions: enabled,
    }),
    [userId, cardCommands, inlineEdit, readings, verifications, enabled],
  );
  const paletteId =
    reactions?.overlay?.kind === "palette"
      ? reactions.overlay.anchor.id
      : undefined;
  const buttons = useMemo(
    () => ({ account, online, open, save, text, anchor, paletteId }),
    [account, online, open, save, text, anchor, paletteId],
  );
  return (
    <PostActionScope value={value}>
      <TimelineRowState value={row}>
        <PostButtons value={buttons}>
          <TimelineReactions value={reactions?.timeline ?? null}>
            <ReactionParticipantFallback value={reactions?.participant ?? null}>
              {children}
            </ReactionParticipantFallback>
          </TimelineReactions>
        </PostButtons>
      </TimelineRowState>
    </PostActionScope>
  );
}
