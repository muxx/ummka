import {
  useCallback,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  firstUnreadReply,
  type openThreadReplyWindow,
} from "./thread-reply-window.ts";

import { useDelayedVisibility } from "./use-delayed-visibility.ts";

type Reader = ReturnType<typeof openThreadReplyWindow>;
type Viewport = {
  isShortOpening(): boolean;
  isReadingAtEnd(): boolean;
};

export function useThreadOpening(
  reader: Reader,
  feedRef: { current: Viewport | null },
  {
    online,
    linkedId,
    openingBoundary,
    userId,
    boundary,
    manualId,
    showReopened,
  }: {
    online: boolean;
    linkedId?: string;
    openingBoundary?: number;
    userId: string;
    boundary?: number;
    manualId?: string;
    showReopened: boolean;
  },
) {
  const [unseenReply, setUnseenReply] = useState<{
    reader: Reader;
    id: string;
  }>();
  // With only the linked reply, prepending a full page can force it to
  // the bottom. Let the already pending forward page supply the missing
  // scroll range. Only defer presentation, never commits or access changes.
  const [staged, setStaged] =
    useState<ReturnType<Reader["getSnapshot"]>["down"]>();
  const announcedBy = useRef<Reader>(undefined);
  const subscribe = useCallback(
    (changed: () => void) =>
      reader.subscribe(() => {
        const next = reader.getSnapshot();
        if (
          next.down.status === "loading" &&
          next.down.initial &&
          !next.down.retrying &&
          next.up.status !== "loading" &&
          next.replies.length > 1 &&
          feedRef.current?.isShortOpening()
        )
          setStaged(next.down);
        const incoming = next.newReply;
        if (incoming?.source === "reopened" && announcedBy.current !== reader) {
          announcedBy.current = reader;
          if (feedRef.current?.isReadingAtEnd() === false)
            setUnseenReply({ reader, id: incoming.id });
        }
        changed();
      }),
    [reader, feedRef],
  );
  const state = useSyncExternalStore(subscribe, reader.getSnapshot);
  // One frame is too short for two signed commits. Bound the wait for
  // a non-scrollable link only. Input, failure or the second page wins.
  const coalescing =
    online && staged === state.down && state.replies.at(-1)?.id === linkedId;
  const expired = useDelayedVisibility(coalescing ? state.down : false, 150);
  const holdOlder = coalescing && !expired;
  // Once published, the older page must stay visible across reconnects.
  if (staged && !holdOlder) setStaged(undefined);
  const release = useCallback(() => setStaged(undefined), []);
  const history = useMemo(
    () => (holdOlder ? state.replies.slice(-1) : [...state.replies].reverse()),
    [holdOlder, state.replies],
  );
  const position =
    boundary === undefined
      ? null
      : reader.getUnreadPosition(
          { lastViewedAt: boundary, userId },
          online && !linkedId && openingBoundary !== undefined,
        );
  const waitingForEarlierUnread = position?.kind === "pending";
  // The target may be beyond the last saved reply even when the cached
  // window reports an end and its forward check runs in the background.
  const unreadBeyondSaved =
    openingBoundary !== undefined &&
    reader.hasStoredWindow &&
    !reader.hasReadPage() &&
    state.replies.length > 0 &&
    (position?.kind === "none" ||
      (position?.kind === "pending" && position.beyondSaved === true));
  const openingPreview =
    waitingForEarlierUnread &&
    boundary !== undefined &&
    !linkedId &&
    state.down.status === "loading" &&
    state.up.status !== "loading"
      ? {
          postId: firstUnreadReply(state.replies, {
            lastViewedAt: boundary,
            userId,
          })?.id,
        }
      : undefined;
  const firstUnread =
    manualId ??
    (position?.kind === "found"
      ? position.postId
      : !waitingForEarlierUnread &&
          showReopened &&
          unseenReply?.reader === reader
        ? unseenReply.id
        : undefined);
  // An earlier server page inserts above the first reply too. Keeping the
  // root pinned above its marker would immediately request the next page.
  const savedStart = reader.showingSavedStart();
  const showStart =
    holdOlder ||
    savedStart ||
    (state.earlier && (!!linkedId || state.earlier.up.status === "end")) ||
    (!state.earlier &&
      !reader.hasLocalEdge("up") &&
      (!online ||
        !state.replies.length ||
        state.up.status === "end" ||
        state.up.status === "restricted" ||
        (!reader.hasStoredWindow &&
          (!reader.hasReadPage() ||
            // A forward page can already project older rows from SQLite.
            (!!linkedId &&
              state.up.status === "loading" &&
              state.up.initial)))));
  const placeOpeningAtEnd =
    unreadBeyondSaved ||
    (openingBoundary === undefined &&
      reader.opensAtEnd &&
      (reader.hasStoredWindow || reader.hasReadPage()));
  return {
    state,
    history,
    holdOlder,
    releaseOlder: holdOlder ? release : undefined,
    firstUnread,
    openingPreview,
    waitingForEarlierUnread,
    placeOpeningAtEnd,
    savedStart,
    showStart,
  };
}
