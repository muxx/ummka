import {
  Component,
  type CSSProperties,
  createRef,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { isMobile, targetPlatform } from "../build-platform.ts";
import type { EntryLanguage } from "../entry/language.ts";
import { eventProfileIds } from "../mattermost/channel-event-details.ts";
import { mergePostObservation } from "../mattermost/channel-post-records.ts";
import {
  type NameFormat,
  teammateName,
} from "../mattermost/channel-profiles.ts";
import {
  type LocalPost,
  localThreadWindowLimit,
} from "../mattermost/local-history.ts";
import { PostObservationSuperseded } from "../mattermost/message-anchors.ts";
import type {
  AccountThreadReads,
  ThreadReadVisit,
} from "../mattermost/thread-read-coordination.ts";
import type { TimelineMessage } from "./conversation-rows.ts";
import { articleKey } from "./conversation-rows.ts";
import { DraftPlaceholder } from "./DraftComposer.tsx";
import { draftCopy } from "./draft-copy.ts";
import { HistoryPageEdge, historyPageError } from "./HistoryPageEdge.tsx";
import {
  LiveUnreadDivider,
  LiveUnreadStatus,
  TimelineEndJump,
  updateEndJump,
  useLiveUnread,
} from "./LiveUnread.tsx";
import { type LiveUnread, unreadViewportPosition } from "./live-unread.ts";
import { OutgoingRecoveryActions } from "./OutgoingRowActions.tsx";
import { OwnPostDeleteUpdates } from "./OwnPublishedPost.tsx";
import { PageEdge } from "./PageEdge.tsx";
import { PanelRetry, PanelState } from "./PanelState.tsx";
import {
  HistoricalPrivateMessage,
  PrivateMessages,
  usePrivateMessageWindow,
} from "./PrivateSystemMessages.tsx";
import { PublishedMentionChannel } from "./PublishedMention.tsx";
import { PublishedReaderWindow } from "./PublishedReaderWindow.tsx";
import { PaneVisible } from "./pane-visible.ts";
import { PostActionScope } from "./post-action-scope.ts";
import { PostCentering, showPostArrival } from "./post-arrival.ts";
import type {
  PublishedLinkLanding,
  PublishedReadingOrigin,
} from "./published-reading-history.ts";
import { ReadingPaneLoading, ThreadRefreshing } from "./ReadingPaneLoading.tsx";
import {
  affectsThreadAccess,
  readSavedThread,
  type SavedThread,
  savedThreadSeed,
  type ThreadOpeningResult,
  threadHistoryAccount,
} from "./read-saved-thread.ts";
import {
  restoreDisclosurePosition,
  type TimelineLayoutScroll,
  TimelineLayoutScrollOwner,
} from "./reading-disclosure.ts";
import { restoreReadingLink } from "./restore-reading-link.ts";
import { ThreadActions } from "./ThreadActions.tsx";
import { ThreadFollowButton } from "./ThreadFollowButton.tsx";
import {
  captureTimelineDayFocus,
  type TimelineDayPost,
  TimelineDays,
} from "./TimelineDays.tsx";
import {
  formatReplyCount,
  type TimelineAuthor,
  TimelinePost,
  useTimelinePostFormat,
} from "./TimelinePost.tsx";
import { openThreadFollowControl } from "./thread-follow-control.ts";
import {
  hasNewThreadUnread,
  type ThreadReadingPlace,
  type ThreadVisitPlace,
} from "./thread-inbox.ts";
import { threadInboxCopy } from "./thread-inbox-copy.ts";
import {
  ThreadMentionAuthors,
  threadAuthors,
} from "./thread-mention-authors.ts";
import { threadOpeningPosition } from "./thread-opening-position.ts";
import { compareReplies } from "./thread-page-policy.ts";
import {
  confirmedReplyOffset,
  firstVisibleThreadReply,
  replyContentBounds,
  threadPreviewInset,
  threadUnreadInset,
  visibleThreadReplyOffset,
} from "./thread-reading-place.ts";
import {
  isLatestThreadWindow,
  knownThreadEnd,
  openThreadReplyWindow,
  type RemovedThreadRoot,
  type ReplyPageObserver,
  type StoredThreadSeed,
  type ThreadHandoffFailure,
  threadJumpPost,
} from "./thread-reply-window.ts";
import {
  playThreadSelectionMotion,
  threadReplyEntranceY,
} from "./thread-selection-motion.ts";
import {
  captureCardFragment,
  type ReadingFragment,
  visibleCardPart,
} from "./timeline-card-fragment.ts";
import { timelinePageReach } from "./timeline-paging.ts";
import { createTimelinePostTouch } from "./timeline-post-touch.ts";
import type { ChannelHistoryAccess } from "./timeline-reader.ts";
import { UnreadReveal } from "./timeline-reveal.ts";
import {
  createTimelineScrollInput,
  startsTimelineDrag,
} from "./timeline-scroll-input.ts";
import { syncTimelineExtent, timelineZoom } from "./timeline-scroll-range.ts";
import {
  appendedMessagePosition,
  captureReceiptPosition,
  consumeTimelineScroll,
  focusOutsideTimelinePost,
  isReadingVisible,
  isTimelineAtEnd,
  isTimelineScrollPosition,
  measureTimelineFrame,
  observeTimelineContent,
  observeTimelineOffset,
  pendingTimelineMovement,
  positionTimelineTarget,
  recordTimelineScroll,
  restoreTimelineAnchor,
  setTimelineScrollTop,
  type TimelineScrollCorrection,
  trackTimelineReader,
  withinEndDistance,
  withinThreadReceiptDistance,
} from "./timeline-viewport.ts";
import { useConversationOutgoing } from "./use-conversation-outgoing.tsx";
import type { DraftSendContext } from "./use-draft-send.ts";
import {
  OwnPublishedPost,
  retainPostRows,
  timelinePostRevision,
} from "./use-own-published-post.ts";
import { PublishedReactions } from "./use-published-reactions.ts";
import { useThreadOpening } from "./use-thread-opening.ts";
import { coversUnread, useThreadPaneRead } from "./use-thread-pane-read.ts";
import { useWorkspaceProfiles } from "./use-workspace-profiles.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import type {
  ThreadInboxModel,
  ThreadInboxRow,
} from "./use-workspace-thread-inbox.ts";
import { workspaceCopy } from "./workspace-copy.ts";
import {
  canRetryHistoryProbe,
  mayKeepCache,
  workspaceFailure,
} from "./workspace-data.ts";
import "./thread-pane.css";

const copy = {
  en: {
    replies: "Replies",
    latestError: "Couldn’t load the latest replies.",
    unknownDate: "Unknown date",
    empty: "No replies yet.",
    up: "Earlier replies haven’t been loaded.",
    down: "Later replies haven’t been loaded.",
    gap: "Replies between these messages haven’t been loaded.",
    gapError: "Couldn’t load the replies between these messages",
    more: "Show replies",
    upError: "Couldn’t load earlier replies",
    downError: "Couldn’t load later replies",
    unavailable: "This thread is no longer available.",
    limited: "This thread is outside the server’s available history.",
    noRoot: "The original message hasn’t been saved on this device.",
    viewUnconfirmed: "Couldn’t confirm the read status",
    personalWriting: "Marking the thread unread…",
    personalConfirmed: "Unread replies start at this message.",
    personalRefused: "The server refused the unread mark.",
    personalOffline: "The unread mark couldn’t be sent while offline.",
    personalLate: "An earlier read request may still mark this thread as read.",
    viewCheck: "Check read status",
    viewChecking: "Checking read status…",
    viewCheckedMissing: "Checked: you aren’t following this thread",
    viewCheckedRead: "Checked: the thread isn’t marked unread",
    viewCheckedUnread: "Checked: the thread is marked unread",
  },
  ru: {
    replies: "Ответы",
    latestError: "Не удалось загрузить последние ответы.",
    unknownDate: "Дата неизвестна",
    empty: "Пока нет ответов.",
    up: "Ответы выше ещё не загружены.",
    down: "Ответы ниже ещё не загружены.",
    gap: "Ответы между этими ещё не загружены.",
    gapError: "Ответы между этими не загрузились",
    more: "Показать ответы",
    upError: "Ответы выше не загрузились",
    downError: "Ответы ниже не загрузились",
    unavailable: "Это обсуждение больше недоступно.",
    limited: "Обсуждение за пределами доступной истории сервера.",
    noRoot: "Исходное сообщение ещё не сохранено на устройстве.",
    viewUnconfirmed: "Не удалось подтвердить отметку",
    personalWriting: "Отмечаем обсуждение непрочитанным…",
    personalConfirmed: "Непрочитанное в треде начинается с этого ответа.",
    personalRefused: "Сервер отклонил отметку.",
    personalOffline: "Ручная отметка не отправлена. Нет связи.",
    personalLate:
      "Предыдущий просмотр ещё может отметить обсуждение прочитанным.",
    viewCheck: "Проверить отметку",
    viewChecking: "Проверяем отметку…",
    viewCheckedMissing: "Проверили: вы не подписаны на этот тред",
    viewCheckedRead: "Проверили: тред не отмечен непрочитанным",
    viewCheckedUnread: "Проверили: тред отмечен непрочитанным",
  },
} as const;
type Reader = ReturnType<typeof openThreadReplyWindow>;
type LocalOpening = Awaited<ReturnType<typeof readSavedThread>>;
export type OpenThreadSession = {
  showLink?: (id: string) => void;
  feed?: RefObject<Pick<
    ThreadFeed,
    | "beginLink"
    | "cancelLinkPosition"
    | "restoreLink"
    | "hasRoot"
    | "holdLinkEnd"
  > | null>;
  reader: Reader;
  following?: ReturnType<typeof openThreadFollowControl>;
};

type Following = ReturnType<typeof openThreadFollowControl>;
type WindowState = ReturnType<Reader["getSnapshot"]>;
type Direction = "up" | "down";
type SelectionMotion = Direction | "neutral";
type InboxWindow = {
  retryRoot?: () => void;
  rootStorageFailure?: boolean;
  confirmedRoot?: LocalPost;
  replyCount?: number;
  opening?: boolean;
  selectionOffset?: number;
  restoreFocus?: boolean;
};
type ReadingWindow = {
  take?: (channelId: string, rootId: string) => ThreadVisitPlace | undefined;
  retained?: ThreadVisitPlace;
  park: (window: ThreadVisitPlace) => void;
  register: (id: string, capture: () => void) => () => void;
};
type LocalReadResult = "ready" | ThreadHandoffFailure;
type Props = {
  localOpening?: ThreadOpeningResult;
  connection: WorkspaceConnection;
  userId: string;
  post: LocalPost | RemovedThreadRoot;
  arrivalRequest?: number;
  prepared?: Reader;
  takeThreadSeed?: () => StoredThreadSeed | undefined;
  preparedRoot?: LocalPost;
  returningToLink?: boolean;
  restoreLinkFocus?: (pane: HTMLElement, control: HTMLElement) => boolean;
  collapsedThreads: boolean;
  teamId: string;
  controlsHost: HTMLDivElement | null;
  locale: EntryLanguage;
  online: boolean;
  author: TimelineAuthor;
  nameFormat: NameFormat;
  sessionIssue: (issue: "session" | "unauthorized") => void;
  eventReader: RefObject<OpenThreadSession | null>;
  onJumpToLatest?: () => void;
  historyByChannel?: ReadonlyMap<string, ChannelHistoryAccess>;
  liveUnread?: LiveUnread;
  onLocalRead?: (result: LocalReadResult) => void;
  onOpened?: () => void;
  onUnavailable?: (reason: "forbidden" | "limited" | "failed") => void;
  renderComposer: (
    rootId: string,
    reader: Reader,
    beginReply?: DraftSendContext["beginReply"],
    deletedRoot?: true,
    typingAuthor?: TimelineAuthor,
  ) => ReactNode;
  reading?: {
    compact: boolean;
    status: (text: string) => void;
    account: AccountThreadReads;
    inbox: ThreadInboxModel | null;
    initial?: ThreadInboxRow;
    messageActions?: boolean;
    visible: boolean;
  };
  inboxWindow?: InboxWindow;
  readingWindow?: ReadingWindow;
};
type HistoryListener = Parameters<
  WorkspaceConnection["subscribeToChannelHistory"]
>[1];
const noReview = () => undefined;
const noSubscription = () => () => {};

export function ReplyOpening({
  locale,
  online,
  typing,
}: Pick<Props, "locale" | "online"> & { typing: boolean }) {
  return (
    <div className="thread-window">
      <ReadingPaneLoading message={workspaceCopy[locale].loadingHistory} />
      <DraftPlaceholder
        language={locale}
        label={draftCopy[locale].reply}
        online={online}
        formattingKey="comment"
        typingLine={
          typing && (
            <div
              className={
                isMobile
                  ? "composer-typing composer-typing--above"
                  : "composer-typing"
              }
            />
          )
        }
      />
    </div>
  );
}

export function ThreadPane(props: Props) {
  const {
    connection,
    post,
    collapsedThreads,
    userId,
    teamId,
    prepared,
    eventReader,
    historyByChannel,
  } = props;
  const historyAccess = historyByChannel?.get(post.channelId);
  const menu = useContext(PostActionScope);
  const selectedWindow = props.readingWindow?.retained;
  const take = props.readingWindow?.take;
  const registerWindow = props.readingWindow?.register;
  const park = props.readingWindow?.park;
  const removedRoot = "deleted" in post ? post : undefined;
  const feed = useRef<ThreadFeed>(null);
  const composer = useRef<HTMLDivElement>(null);
  const focus = useRef<ThreadReadingPlace["focus"]>(undefined);
  const [session, setSession] = useState<{
    reader: Reader;
    inboxLink?: { id: string };
    following?: Following;
    restoredRoot?: LocalPost;
    waitingForContext?: boolean;
    retained?: ThreadVisitPlace;
  } | null>(null);
  const showLink = useCallback((id: string) => {
    setSession((current) => current && { ...current, inboxLink: { id } });
  }, []);
  const rootId = post.rootId ?? post.id;
  const read = useThreadPaneRead(
    props.reading?.account,
    removedRoot ? null : props.reading?.inbox,
    teamId,
    post.channelId,
    rootId,
    props.reading?.initial,
    props.online,
    props.sessionIssue,
    eventReader,
  );
  const [opening, setOpening] = useState<{
    post: Props["post"];
    retained?: ThreadVisitPlace;
    lastViewedAt?: number;
    snapshot?: SavedThread;
    seed?: StoredThreadSeed;
    readContext?: LocalOpening["readContext"];
    removed?: ReadonlySet<string>;
    current?: () => boolean;
    handoff?: (listener: HistoryListener) => void;
  }>();
  const [openingFailure, setOpeningFailure] = useState<
    "storage" | "forbidden"
  >();
  const [readAttempt, setReadAttempt] = useState(0);
  const initialPosition = useRef({
    post,
    localOpening: props.localOpening,
    takeThreadSeed: props.takeThreadSeed,
    mark: read.openingMark ?? props.reading?.initial,
    confirmed: !!read.openingMark,
  });
  const publishLocalRead = useEffectEvent((result: LocalReadResult) =>
    props.onLocalRead?.(result),
  );
  const rejectLocalRead = useEffectEvent(() =>
    props.onUnavailable?.("forbidden"),
  );
  const openingError = useEffectEvent((error: unknown) => {
    const issue = workspaceFailure(error, "storage");
    if (issue === "session" || issue === "unauthorized")
      props.sessionIssue(issue);
    setOpeningFailure(issue === "storage" ? "storage" : "forbidden");
  });
  const markAtLeave = useEffectEvent(
    () => props.reading?.inbox?.latestMembership(rootId) ?? read.openingMark,
  );
  const deleted = !!removedRoot;
  useLayoutEffect(() => {
    const controller = new AbortController();
    const initial = initialPosition.current;
    setOpeningFailure(undefined);
    if (prepared && !deleted) {
      setOpening({ post: initial.post });
      return;
    }
    // Replay the same committed publications a mounted reader would see, in order.
    const removed = new Set<string>();
    const pending: Parameters<HistoryListener>[] = [];
    let revision = 0;
    let readingRevision = -1;
    const unwatch = connection.subscribeToChannelHistory(
      initial.post.channelId,
      (source, changes, order, dispatch, reaction, access) => {
        const relevant = changes?.filter(
          (row) =>
            row.kind === "remove" || row.id === rootId || row.rootId === rootId,
        );
        for (const change of relevant ?? []) {
          if (change.kind === "remove") removed.add(change.id);
        }
        if (relevant?.length || access?.length || reaction) {
          if (
            affectsThreadAccess(rootId, access) ||
            relevant?.some((row) =>
              row.kind === "save"
                ? !row.cachedProjection
                : row.id === rootId || row.id === initial.post.id,
            )
          )
            revision++;
          pending.push([source, relevant, order, dispatch, reaction, access]);
        }
      },
    );
    const handoff = (listener: HistoryListener) => {
      unwatch();
      for (const event of pending.splice(0)) listener(...event);
    };
    const previous = selectedWindow ?? take?.(initial.post.channelId, rootId);
    const opened = (
      { snapshot, place, readContext }: LocalOpening,
      at: number,
      updatedRoot?: LocalPost,
    ) => {
      const current = () => accept(at);
      if (!current()) return;
      if (
        removedRoot &&
        snapshot.kind === "unavailable" &&
        snapshot.reason === "deleted"
      ) {
        setOpening({ post: removedRoot, current, handoff });
        return;
      }
      if (snapshot.kind === "unavailable") {
        unwatch();
        if (initial.takeThreadSeed) publishLocalRead("refused");
        if (snapshot.reason !== "reply") rejectLocalRead();
        setOpeningFailure("forbidden");
        return;
      }
      if (removedRoot) {
        // The signed deletion can be known before a body or an interval exists.
        setOpening({ post: removedRoot, current, handoff });
        return;
      }
      if (initial.takeThreadSeed) {
        // A publication expired the handoff. Never use the captured permalink
        // body as a substitute for the replacement history window.
        const address = {
          channelId: initial.post.channelId,
          teamId,
          rootId,
          collapsedThreads,
        };
        const seed =
          snapshot.kind === "ready" &&
          savedThreadSeed(connection, address, snapshot);
        const post = seed && threadJumpPost(seed, address, initial.post.id);
        if (!seed || !post) {
          unwatch();
          publishLocalRead("missing");
          return;
        }
        publishLocalRead("ready");
        setOpening({ post, seed, current, handoff });
        return;
      }
      publishLocalRead(snapshot.kind);
      setOpening({
        readContext,
        removed,
        current,
        handoff,
        post:
          updatedRoot && !("deleted" in initial.post) && !initial.post.rootId
            ? mergePostObservation(initial.post, updatedRoot, "refresh")
            : initial.post,
        lastViewedAt: initial.mark?.unreadReplies
          ? initial.mark.lastViewedAt
          : undefined,
        ...(snapshot.kind === "ready" && {
          snapshot,
          retained: place && previous ? { ...previous, place } : undefined,
        }),
      });
    };
    function failed(error: unknown, at: number) {
      if (!accept(at)) return;
      unwatch();
      if (initial.takeThreadSeed && error instanceof PostObservationSuperseded)
        publishLocalRead("superseded");
      else if (initial.takeThreadSeed && canRetryHistoryProbe(error))
        publishLocalRead("missing");
      else {
        if (
          initial.takeThreadSeed &&
          workspaceFailure(error, "storage") === "forbidden"
        )
          publishLocalRead("refused");
        openingError(error);
      }
    }
    function accept(at: number) {
      if (controller.signal.aborted) return false;
      if (at === revision) return true;
      if (readingRevision !== revision) load("prepare");
      return false;
    }
    function load(phase: "prepare" | "open") {
      const at = revision;
      readingRevision = at;
      const previousEvents = pending.length;
      void readSavedThread(
        connection,
        { channelId: initial.post.channelId, teamId, rootId, collapsedThreads },
        removedRoot ? undefined : previous?.place,
        !removedRoot && (initial.post.rootId || initial.takeThreadSeed)
          ? initial.post
          : undefined,
        removedRoot ? undefined : initial.mark,
        controller.signal,
        phase,
        initial.confirmed,
        removed,
        () => at !== revision,
      ).then(
        (result) => {
          // SQLite already applied every publication preceding this read. Keep its
          // certified cursors. A missing window still needs the in-flight events.
          if (result.snapshot.kind !== "missing")
            pending.splice(0, previousEvents);
          opened(result, at);
        },
        (error) => failed(error, at),
      );
    }
    const seed = !readAttempt && !deleted && initial.takeThreadSeed?.();
    if (seed) {
      publishLocalRead("ready");
      setOpening({
        post: initial.post,
        seed,
        handoff,
        current: () => accept(0),
      });
      return () => {
        controller.abort();
        unwatch();
      };
    }
    const local = !readAttempt && !deleted && initial.localOpening;
    if (local) {
      if ("result" in local) opened(local.result, revision, local.updatedRoot);
      else failed(local.error, revision);
    } else load(deleted ? "prepare" : "open");
    return () => {
      controller.abort();
      unwatch();
    };
  }, [
    connection,
    teamId,
    rootId,
    collapsedThreads,
    prepared,
    deleted,
    readAttempt,
    selectedWindow,
    take,
    removedRoot,
  ]);
  useLayoutEffect(() => {
    if (!opening || (opening.current && !opening.current())) return;
    const { post: initialPost, retained, lastViewedAt, snapshot } = opening;
    const { channelId } = initialPost;
    const published = "deleted" in initialPost ? undefined : initialPost;
    const scope = { channelId, rootId, collapsedThreads };
    const account = threadHistoryAccount(connection, teamId);
    let reader =
      prepared ??
      openThreadReplyWindow(
        account,
        scope,
        published?.rootId && !opening.removed?.has(published.id)
          ? published
          : snapshot && lastViewedAt !== undefined
            ? { lastViewedAt, userId }
            : undefined,
        published?.rootId === null ? published : undefined,
        opening.seed ??
          (snapshot
            ? savedThreadSeed(
                connection,
                { ...scope, teamId },
                snapshot,
                !published?.rootId &&
                  (retained && !retained.place.pendingUnread
                    ? retained.place.atEnd
                    : lastViewedAt === undefined),
              )
            : undefined),
        "deleted" in initialPost ? initialPost : undefined,
      );
    const follow = (current: Reader) =>
      collapsedThreads
        ? openThreadFollowControl(
            connection,
            teamId,
            channelId,
            rootId,
            current,
          )
        : undefined;
    let following = follow(reader);
    let changedDuringRead = opening.readContext ? new Set<string>() : undefined;
    setSession({
      reader,
      following,
      retained,
      waitingForContext: !!opening.readContext,
    });
    // A signed page can win while SQLite looks for an older interval.
    // Only changes to the sampled posts or their access invalidate the fragment.
    async function prepareContext(
      current: Reader,
      readContext: NonNullable<LocalOpening["readContext"]>,
    ) {
      const active = () => !current.signal.aborted && !current.hasReadPage();
      try {
        const context = await readContext();
        if (!active()) return;
        if (context.kind === "unavailable") {
          if (context.reason !== "reply") rejectLocalRead();
          setOpeningFailure("forbidden");
          current.close();
        } else if (
          changedDuringRead &&
          context.kind === "ready" &&
          !changedDuringRead.has(rootId) &&
          !changedDuringRead.has(initialPost.id) &&
          !context.replies.some((row) => changedDuringRead?.has(row.id))
        ) {
          current.showEarlier(
            savedThreadSeed(connection, { ...scope, teamId }, context),
          );
        }
      } catch (error) {
        // An optional cache miss must not cancel usable signed pages.
        // Session and access failures still retire the reader.
        if (active() && !mayKeepCache(workspaceFailure(error, "storage"))) {
          openingError(error);
          current.close();
        }
      } finally {
        changedDuringRead = undefined;
        if (active())
          setSession((previous) =>
            previous?.reader === current
              ? { ...previous, waitingForContext: false }
              : previous,
          );
      }
    }
    if (opening.readContext) void prepareContext(reader, opening.readContext);
    eventReader.current = { reader, following, showLink, feed };
    const apply: HistoryListener = (
      _source,
      changes,
      _order,
      _dispatch,
      reaction,
      access,
    ) => {
      if (connection.lifetime.aborted) return;
      if (changedDuringRead) {
        if (reader.hasReadPage() || affectsThreadAccess(rootId, access))
          changedDuringRead = undefined;
        else {
          if (reaction) changedDuringRead.add(reaction.postId);
          for (const row of changes ?? [])
            if (
              row.kind === "remove" ||
              row.id === rootId ||
              row.rootId === rootId
            )
              changedDuringRead.add(row.id);
        }
      }
      for (const restriction of access ?? [])
        reader.restrictHistory(restriction);
      if (changes?.some((row) => row.kind === "remove" && row.id === rootId))
        reader.deleteRoot({
          kind: "deleted",
          channelId,
          postId: rootId,
          rootId: null,
        });
      const restored = changes && reader.restoredWindow(changes);
      if (restored && !historyByChannel?.get(channelId)?.revoked) {
        following?.close();
        if (reader !== prepared) reader.close();
        reader = openThreadReplyWindow(
          account,
          scope,
          undefined,
          undefined,
          restored,
        );
        following = follow(reader);
        eventReader.current = { reader, following, showLink, feed };
        setSession({
          reader,
          following,
          restoredRoot: restored.root,
        });
      }
      if (changes) reader.confirmBodies(changes);
      if (reaction) reader.applyReactionSnapshot(reaction);
    };
    opening.handoff?.(apply);
    const unsubscribe = connection.subscribeToChannelHistory(channelId, apply);
    const unregister = registerWindow?.(rootId, () => {
      if (!park || reader === prepared) return;
      const place = feed.current?.getReadingPlace();
      if (place?.id) {
        const rows = reader.getSnapshot().replies;
        const index = rows.findIndex((row) => row.id === place.id);
        if (index >= 0) {
          place.previousId = rows[index - 1]?.id;
          place.nextId = rows[index + 1]?.id;
        }
      }
      const current = reader.getSnapshot();
      if (
        place &&
        current.root &&
        !current.unavailable &&
        (reader.hasStoredWindow || reader.hasReadPage())
      )
        park({
          rootId,
          channelId,
          rootCreatedAt: current.root.createAt,
          place: {
            ...place,
            markAtLeave: markAtLeave(),
            latestReplyAt:
              current.down.status === "end"
                ? current.replies.at(-1)?.createAt
                : undefined,
            focus: focus.current,
            composerHeight: composer.current?.getBoundingClientRect().height,
          },
        });
    });
    return () => {
      if (eventReader.current?.reader === reader) eventReader.current = null;
      unsubscribe();
      unregister?.();
      following?.close();
      if (reader !== prepared) reader.close();
    };
  }, [
    connection,
    collapsedThreads,
    opening,
    rootId,
    userId,
    prepared,
    teamId,
    eventReader,
    registerWindow,
    showLink,
    park,
    historyByChannel,
  ]);
  useLayoutEffect(() => {
    if (!session || (!read.denied && !historyAccess)) return;
    const { reader } = session;
    if (read.denied || historyAccess?.revoked) {
      reader.unavailable("forbidden");
      return;
    }
    if (!historyAccess) return;
    reader.restrictHistory(
      { kind: "cutoff", time: historyAccess.cutoff },
      post.rootId ? undefined : post.createAt,
    );
    for (const [postId, kind] of historyAccess.unavailablePosts ?? [])
      reader.restrictHistory({ kind, postId });
  }, [session, historyAccess, post, read.denied]);
  if (openingFailure)
    return (
      <PanelState
        variant="error"
        role="alert"
        message={
          openingFailure === "storage"
            ? workspaceCopy[props.locale].storage
            : copy[props.locale].unavailable
        }
        action={
          openingFailure === "storage" ? (
            <PanelRetry onClick={() => setReadAttempt((n) => n + 1)}>
              {workspaceCopy[props.locale].retry}
            </PanelRetry>
          ) : undefined
        }
      />
    );
  if (!session)
    return post.rootId ? (
      <ReplyOpening
        locale={props.locale}
        online={props.online}
        typing={!!connection.incomingTyping}
      />
    ) : (
      <ReadingPaneLoading
        message={workspaceCopy[props.locale].loadingHistory}
      />
    );
  // Recovery creates a new history window even when this visit originally had parked replies.
  const observeBeforeOpen = Boolean(
    props.reading?.inbox &&
      !removedRoot &&
      (session.restoredRoot || (!prepared && !post.rootId)),
  );
  const preparedOpening = initialPosition.current.localOpening;
  const preparedMark =
    preparedOpening && "result" in preparedOpening
      ? preparedOpening.confirmedMark
      : undefined;
  // A prepared selection can start fetching the unread page while its independent
  // point membership check still guards read receipts and menu actions.
  const navigationMark =
    read.openingMark ??
    (read.pending &&
    preparedMark === props.reading?.inbox?.currentMembership(rootId)
      ? preparedMark
      : undefined);
  const unreadBoundary = navigationMark?.unreadReplies
    ? navigationMark.lastViewedAt
    : undefined;
  const personalUnread = collapsedThreads
    ? read.visit &&
      props.reading?.messageActions &&
      !removedRoot &&
      !read.denied
      ? {
          surface: "thread" as const,
          channelId: post.channelId,
          busy:
            read.actionState === "pending" ||
            read.manual?.status === "writing" ||
            read.manual?.status === "unknown",
          mark(target: LocalPost) {
            void read.markFromPost(target);
          },
        }
      : undefined
    : menu?.personalUnread && {
        ...menu.personalUnread,
        surface: "thread" as const,
      };
  return (
    <PostActionScope value={menu && { ...menu, personalUnread }}>
      <ThreadContent
        {...props}
        {...session}
        post={session.restoredRoot ?? post}
        inboxWindow={
          session.restoredRoot && props.inboxWindow
            ? {
                ...props.inboxWindow,
                confirmedRoot: session.restoredRoot,
              }
            : props.inboxWindow
        }
        checkingOpeningMark={observeBeforeOpen && read.pending}
        waitingForMark={observeBeforeOpen && read.pending && !navigationMark}
        newOpeningUnread={
          observeBeforeOpen &&
          !read.manual &&
          hasNewThreadUnread(session.retained?.place, navigationMark)
        }
        openingBoundary={observeBeforeOpen ? unreadBoundary : undefined}
        retryObservation={read.retryObservation}
        commandAction={read.action}
        manual={read.manual}
        lastViewedAt={unreadBoundary}
        endReceipt={post.rootId ? undefined : read.pendingEnd}
        readThrough={read.readThrough}
        lastReplyAt={read.lastReplyAt ?? navigationMark?.lastReplyAt}
        confirmView={
          props.reading?.visible && read.canAutoRead
            ? read.confirmView
            : undefined
        }
        readVisit={read.visit}
        checkView={read.checkView}
        feedRef={feed}
        focusRef={focus}
        composerRef={composer}
      />
    </PostActionScope>
  );
}

export function ThreadContent({
  reader,
  onJumpToLatest,
  waitingForContext,
  following,
  controlsHost,
  reading,
  teamId,
  commandAction,
  collapsedThreads,
  connection,
  userId,
  post,
  arrivalRequest,
  inboxLink,
  returningToLink,
  restoreLinkFocus,
  preparedRoot,
  online,
  locale,
  author,
  nameFormat,
  sessionIssue,
  renderComposer,
  onOpened,
  confirmView,
  readVisit,
  checkView,
  checkingOpeningMark,
  waitingForMark,
  openingBoundary,
  newOpeningUnread,
  retryObservation,
  lastViewedAt,
  endReceipt,
  readThrough,
  lastReplyAt,
  manual,
  onUnavailable,
  inboxWindow,
  readingWindow,
  retained,
  historyByChannel,
  liveUnread,
  feedRef,
  focusRef,
  composerRef,
}: Props & {
  inboxLink?: { id: string };
  checkingOpeningMark: boolean;
  waitingForMark: boolean;
  openingBoundary?: number;
  newOpeningUnread: boolean;
  retryObservation?: () => void;
  commandAction?: "read" | "unread";
  lastViewedAt?: number;
  endReceipt?: ReturnType<typeof useThreadPaneRead>["pendingEnd"];
  readThrough?: number;
  lastReplyAt?: number;
  manual?: ReturnType<typeof useThreadPaneRead>["manual"];
  confirmView?: ReturnType<typeof useThreadPaneRead>["confirmView"];
  readVisit?: ThreadReadVisit;
  checkView?: ReturnType<typeof useThreadPaneRead>["checkView"];
  reader: Reader;
  waitingForContext?: boolean;
  following?: Following;
  retained?: ThreadVisitPlace;
  feedRef: { current: ThreadFeed | null };
  focusRef: { current: ThreadReadingPlace["focus"] };
  composerRef: { current: HTMLDivElement | null };
}) {
  const restoreRetryFocus = useCallback((button: HTMLButtonElement | null) => {
    if (!button) return;
    return () => {
      if (button === button.ownerDocument.activeElement)
        button
          .closest<HTMLElement>(".thread-feed")
          ?.focus({ preventScroll: true });
    };
  }, []);
  const historyAccess = historyByChannel?.get(post.channelId);
  const review = useSyncExternalStore(
    readVisit?.subscribeAutoReview ?? noSubscription,
    readVisit?.getAutoReview ?? noReview,
  );
  const missingMembership = manual?.status === "checked" && !manual.mark;
  const observed = review?.mark;
  const boundary = observed?.lastViewedAt ?? lastViewedAt;
  const {
    state,
    history,
    holdOlder,
    releaseOlder,
    firstUnread,
    openingPreview,
    waitingForEarlierUnread,
    placeOpeningAtEnd,
    savedStart,
    showStart,
  } = useThreadOpening(reader, feedRef, {
    online,
    linkedId: post.rootId ? post.id : undefined,
    openingBoundary,
    userId,
    boundary:
      missingMembership || (manual?.mark ?? observed)?.unreadReplies === 0
        ? undefined
        : boundary,
    manualId: manual?.postId,
    showReopened:
      !observed && !missingMembership && manual?.mark?.unreadReplies !== 0,
  });
  const arrival = useSyncExternalStore(
    liveUnread?.subscribe ?? noSubscription,
    () =>
      liveUnread?.getLatestReply(
        state.replies,
        userId,
        reader.isReplyVerified,
        readVisit?.coversReply,
      ),
  );
  const [reached, setReached] = useState<string>();
  const last = state.replies.at(-1);
  // A permalink can land directly on the last reply. Both adjacent pages
  // exclude it, so verify that end just as we do after a scroll.
  const linkedEnd = post.rootId && last?.id === post.id;
  const reachedEnd =
    state.down.status === "end" && last && (last.id === reached || linkedEnd)
      ? last
      : undefined;
  const verifiedEnd = reachedEnd && reader.isReplyVerified(reachedEnd.id);
  // Keep each receipt in a link visit bounded to a signed row. A live
  // event can identify a different reply in the same millisecond.
  // A saved window can verify the target on its first refresh, before
  // verifyEnd is needed. Remember the boundary for this reader only.
  const [linkedReader, setLinkedReader] = useState<Reader>();
  const boundedLink =
    linkedReader === reader || Boolean(linkedEnd && reachedEnd);
  if (boundedLink && linkedReader !== reader) setLinkedReader(reader);
  const limit = boundedLink
    ? verifiedEnd
      ? reachedEnd.id
      : post.id
    : undefined;
  const liveReply =
    arrival && readThrough !== undefined && arrival.createAt > readThrough
      ? arrival
      : undefined;
  const pendingEnd =
    endReceipt !== undefined && last?.createAt === endReceipt.at;
  // A second reply can share the last timestamp. A receipt for either
  // would also mark the other, so verify the signed count first.
  const missingReplies =
    pendingEnd &&
    endReceipt.kind === "reply" &&
    !coversUnread(endReceipt.membership, reader.readReceiptWindow());
  const replyToRead =
    !boundedLink && liveReply
      ? liveReply
      : verifiedEnd &&
          (pendingEnd ||
            (lastViewedAt !== undefined &&
              reachedEnd.createAt > lastViewedAt) ||
            liveReply)
        ? reachedEnd
        : undefined;
  // A tied reply may sort before the last ID even after verification.
  const endCheck =
    reachedEnd &&
    `${reachedEnd.id}:${pendingEnd ? endReceipt.membership.unreadReplies : 0}`;
  const checkingEnd = useRef<string>(undefined);
  const mark = useEffectEvent(async (signal: AbortSignal) => {
    const confirmed = await confirmView?.(
      signal,
      () => reader.readReceiptWindow(limit),
      replyToRead,
      pendingEnd
        ? {
            isEndVisible: () => {
              const visible = visibleEndWindow().atEnd;
              // The browser may coalesce scrolling away and back into one
              // event. Let the next measurement report even the same last ID.
              if (
                !visible &&
                !signal.aborted &&
                !feedRef.current?.isReceiptEnd()
              )
                setReached(undefined);
              return visible;
            },
          }
        : undefined,
    );
    if (confirmed && readVisit)
      liveUnread?.retireCovered(readVisit.coversReply);
    return confirmed;
  });
  const [refreshed, setRefreshed] = useState<Reader>();
  useEffect(() => {
    if (state.down.status === "error") checkingEnd.current = undefined;
    if (
      !online ||
      !confirmView ||
      refreshed !== reader ||
      !reachedEnd ||
      (verifiedEnd && !missingReplies) ||
      (!pendingEnd &&
        (lastViewedAt === undefined || reachedEnd.createAt <= lastViewedAt)) ||
      checkingEnd.current === endCheck ||
      state.unavailable ||
      review
    )
      return;
    if (reader.verifyEnd()) checkingEnd.current = endCheck;
  }, [
    online,
    confirmView,
    refreshed,
    reader,
    reachedEnd,
    endCheck,
    verifiedEnd,
    missingReplies,
    pendingEnd,
    state.down.status,
    lastViewedAt,
    state.unavailable,
    review,
  ]);
  const canMark = Boolean(
    confirmView &&
      (lastViewedAt !== undefined || replyToRead) &&
      !missingReplies &&
      !state.refreshFailure &&
      (!pendingEnd || endReceipt.kind !== "mention" || verifiedEnd) &&
      !review &&
      refreshed === reader &&
      reader.hasReadPage() &&
      (!linkedEnd || !reachedEnd || verifiedEnd) &&
      reader.pendingTailCursor() === undefined &&
      (post.rootId || verifiedEnd || !waitingForEarlierUnread) &&
      state.isFollowing !== false &&
      state.root &&
      !state.unavailable &&
      (verifiedEnd ||
        state.up.status === "ready" ||
        state.up.status === "end") &&
      (state.down.status === "end" ||
        (!replyToRead && state.down.status === "ready")),
  );
  const [failedTarget, setFailedTarget] = useState<string>();
  const [checkingVisit, setCheckingVisit] = useState<ThreadReadVisit>();
  const checking = readVisit !== undefined && checkingVisit === readVisit;
  const checkRequest = useRef<{
    visit: ThreadReadVisit;
    controller: AbortController;
    result: ReturnType<NonNullable<typeof checkView>>;
  } | null>(null);
  const readAction = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!online) {
      setCheckingVisit(undefined);
      return;
    }
    return () => {
      const pending = checkRequest.current;
      if (pending && pending.visit === readVisit) {
        pending.controller.abort();
        checkRequest.current = null;
      }
    };
  }, [readVisit, online]);
  const focusHeading = useCallback(() => {
    readAction.current
      ?.closest("aside")
      ?.querySelector<HTMLElement>(".thread-heading h2")
      ?.focus({ preventScroll: true });
  }, []);
  const visibleEndWindow = useEffectEvent(() => {
    const window = reader.readReceiptWindow();
    return {
      ...window,
      atEnd: Boolean(
        window.atEnd &&
          !(post.rootId && readVisit?.getUncertainty()?.recovery?.endMention) &&
          online &&
          reading?.visible &&
          refreshed === reader &&
          !state.unavailable &&
          state.isFollowing !== false &&
          !reader.pendingTailCursor() &&
          document.visibilityState === "visible" &&
          document.hasFocus() &&
          feedRef.current?.isReceiptEnd(),
      ),
    };
  });
  const attachReadAction = useCallback(
    (button: HTMLButtonElement | null) => {
      readAction.current = button;
      return () => {
        if (button && button === document.activeElement) focusHeading();
        readAction.current = null;
      };
    },
    [focusHeading],
  );
  async function verifyView() {
    if (!online || !checkView || !readVisit) return;
    if (checkRequest.current) return checkRequest.current.result;
    const controller = new AbortController();
    const result = checkView(
      controller.signal,
      () => {
        if (
          readAction.current
            ?.closest(".thread-window")
            ?.contains(document.activeElement)
        )
          focusHeading();
      },
      visibleEndWindow,
      reader.verifyEnd,
    );
    const request = { visit: readVisit, controller, result };
    checkRequest.current = request;
    setCheckingVisit(readVisit);
    try {
      return await result;
    } finally {
      if (checkRequest.current === request) {
        checkRequest.current = null;
        setCheckingVisit(undefined);
      }
    }
  }
  const recover = useEffectEvent(verifyView);
  const uncertainty = review && readVisit?.getUncertainty();
  const wasOffline = useRef(!online);
  const visible =
    reading?.visible && refreshed === reader && !state.unavailable;
  const endId = reachedEnd?.id;
  useEffect(() => {
    const reconnect = wasOffline.current;
    wasOffline.current = !online;
    if (!online || !visible || uncertainty?.action !== "auto" || !readVisit)
      return;
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    let delay = 2000;
    async function check() {
      clearTimeout(timer);
      if (
        document.visibilityState !== "visible" ||
        !document.hasFocus() ||
        readVisit?.getUncertainty() !== uncertainty
      )
        return;
      // Focus, viewport and network events share the server's cooldown.
      const remaining = (uncertainty?.recovery?.checkAfter ?? 0) - Date.now();
      if (remaining > 0) {
        timer = setTimeout(check, remaining);
        return;
      }
      if ((await recover()) && !stopped) {
        clearTimeout(timer);
        timer = setTimeout(check, delay);
        delay = Math.min(30000, delay * 2);
      }
    }
    // Let the reconnect refresh reserve its inbox order before the point read.
    timer = setTimeout(check, reconnect || endId ? 0 : 1500);
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      stopped = true;
      clearTimeout(timer);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [online, visible, uncertainty, readVisit, endId]);
  const retryRead = useRef<(() => void) | null>(null);
  const marked = useRef<string>(undefined);
  // A second device can read the reply while leaving its mention.
  // Restart the pending check even though the last reply ID stayed the same.
  const readTarget = replyToRead
    ? pendingEnd &&
      replyToRead.createAt === endReceipt.at &&
      endReceipt.kind === "mention"
      ? `mention:${replyToRead.id}`
      : replyToRead.id
    : "entry";
  const readFailed = canMark && failedTarget === readTarget;
  const retryOnly = pendingEnd && readFailed;
  const finishMark = useEffectEvent(() => {
    if (
      !readVisit?.getAutoReview() &&
      document.activeElement === readAction.current
    )
      focusHeading();
    setFailedTarget(undefined);
  });
  useEffect(() => {
    if (!online || !canMark || marked.current === readTarget) return;
    const lifetime = new AbortController();
    let attempt: AbortController | undefined;
    function leave() {
      attempt?.abort();
      attempt = undefined;
    }
    async function read() {
      if (document.visibilityState !== "visible" || !document.hasFocus()) {
        leave();
        return;
      }
      if (attempt || lifetime.signal.aborted || marked.current === readTarget)
        return;
      const current = new AbortController();
      attempt = current;
      try {
        const confirmed = await mark(current.signal);
        if (confirmed && readVisit?.isCurrent()) {
          if (!current.signal.aborted) marked.current = readTarget;
          finishMark();
        }
      } catch {
        if (readVisit?.isCurrent()) setFailedTarget(readTarget);
      } finally {
        if (attempt === current) attempt = undefined;
      }
    }
    retryRead.current = read;
    function autoRead() {
      if (document.visibilityState !== "visible") leave();
      else if (!retryOnly) void read();
    }
    autoRead();
    window.addEventListener("focus", autoRead);
    window.addEventListener("blur", leave);
    document.addEventListener("visibilitychange", autoRead);
    return () => {
      lifetime.abort();
      leave();
      retryRead.current = null;
      window.removeEventListener("blur", leave);
      window.removeEventListener("focus", autoRead);
      document.removeEventListener("visibilitychange", autoRead);
    };
  }, [online, canMark, readTarget, readVisit, retryOnly]);
  const [localFailure, setLocalFailure] = useState<ReturnType<
    typeof workspaceFailure
  > | null>(null);
  const text = copy[locale];
  const workspace = workspaceCopy[locale];
  // Navigation needs the target in context. Receipts and unread placement
  // still wait for reader.open() to finish refreshing the window.
  const confirmedArrival =
    arrivalRequest !== undefined && reader.hasTargetContext();
  const readyReader = confirmedArrival || refreshed === reader ? reader : null;
  const reportOpen = useEffectEvent(() => {
    const current = reader.getSnapshot();
    if (current.unavailable) return;
    if (
      !confirmedArrival &&
      (current.refreshFailure ||
        current.up.status === "error" ||
        current.down.status === "error")
    )
      onUnavailable?.("failed");
    else onOpened?.();
  });
  useEffect(() => {
    if (readyReader) reportOpen();
  }, [readyReader]);
  const observeReplyPage = useCallback<ReplyPageObserver>(
    (before, received, latest) =>
      liveUnread?.record(
        { kind: "signed-page" },
        received,
        before,
        userId,
        feedRef.current?.getUnreadReadingPosition() ?? "inactive",
        latest,
      ),
    [feedRef, liveUnread, userId],
  );
  useLayoutEffect(
    () =>
      reader.observeReadingPlace?.(
        () => feedRef.current?.getProjectionPlace() ?? retained?.place,
      ),
    [reader, feedRef, retained],
  );
  useLayoutEffect(
    () => reader.watchReplyPages(observeReplyPage),
    [reader, observeReplyPage],
  );
  const confirmedRoot = inboxWindow?.confirmedRoot;
  const hasAvailableRoot = !inboxWindow || Boolean(confirmedRoot);
  const mayOpen = !waitingForMark && hasAvailableRoot;
  // Claim the opening cursors before either edge's passive effect runs.
  // The actual reads are asynchronous and can finish in either order.
  useLayoutEffect(() => {
    let active = true;
    if (!online) reader.cancelQueuedCheck();
    else if (mayOpen) {
      if (confirmedRoot) reader.confirmRoot(confirmedRoot);
      void reader
        .open(
          openingBoundary === undefined
            ? undefined
            : { lastViewedAt: openingBoundary, userId },
          {
            pendingUnread: !!feedRef.current?.getReadingPlace()?.pendingUnread,
            newUnread: newOpeningUnread,
          },
        )
        .then(() => {
          if (active && !reader.getSnapshot().unavailable) setRefreshed(reader);
        });
    }
    return () => {
      active = false;
    };
  }, [
    online,
    reader,
    confirmedRoot,
    mayOpen,
    openingBoundary,
    userId,
    newOpeningUnread,
    feedRef,
  ]);
  const published = "deleted" in post ? undefined : post;
  const candidate = state.root ?? (post.rootId ? preparedRoot : published);
  const rootCreatedAt = "deleted" in post ? post.createAt : candidate?.createAt;
  const historyCutoff = Math.max(
    historyAccess?.cutoff ?? 0,
    state.firstInaccessiblePostTime ?? 0,
  );
  const localDenial =
    localFailure === "session" ||
    localFailure === "unauthorized" ||
    localFailure === "forbidden"
      ? localFailure
      : undefined;
  const own = useContext(OwnPublishedPost);
  const menu = useContext(PostActionScope);
  const paneVisible = useContext(PaneVisible);
  const reactions = useContext(PublishedReactions);
  const readerOpener = useContext(PublishedReaderWindow)?.opener;
  const formOrigin = own?.form?.kind === "edit" ? undefined : own?.form?.origin;
  const dialogOrigin =
    readerOpener ?? formOrigin ?? menu?.anchor ?? reactions?.overlay?.anchor;
  const ownRoot = own?.readings.get(reader.rootId);
  const hidePublished = ownRoot?.kind === "unavailable";
  const inaccessible =
    localDenial ??
    (historyAccess?.revoked ? "forbidden" : undefined) ??
    (rootCreatedAt !== undefined && rootCreatedAt <= historyCutoff
      ? "limited"
      : undefined) ??
    (hidePublished ? "deleted" : state.unavailable);
  const deletedRoot = inaccessible === "deleted";
  const inbox = reading?.inbox;
  useLayoutEffect(() => {
    if (inaccessible === "archived")
      inbox?.restrictWindows(post.channelId, {
        kind: "body",
        postId: reader.rootId,
      });
  }, [inaccessible, inbox, post.channelId, reader.rootId]);
  const privateReplies = useContext(PrivateMessages);
  useLayoutEffect(() => {
    if (
      inaccessible === "forbidden" ||
      inaccessible === "limited" ||
      inaccessible === "deleted"
    )
      privateReplies?.discardPersonal(post.channelId, reader.rootId);
  }, [privateReplies, inaccessible, post.channelId, reader.rootId]);
  const personal = usePrivateMessageWindow(
    inaccessible
      ? undefined
      : { channelId: post.channelId, rootId: reader.rootId },
    state.down.status === "end" ? feedRef : undefined,
  );
  useEffect(() => {
    if (inaccessible === "session" || inaccessible === "unauthorized")
      sessionIssue(inaccessible);
    if (inaccessible === "limited" || inaccessible === "forbidden")
      onUnavailable?.(inaccessible);
  }, [sessionIssue, inaccessible, onUnavailable]);
  const { channelId, rootId: parentId } = post;
  useEffect(() => {
    if (!parentId || inaccessible || state.root) return;
    let active = true;
    void connection.readSavedPost(channelId, parentId).then(
      (row) => {
        if (active && row && !reader.getSnapshot().root)
          reader.confirmRoot(row);
      },
      (error) => {
        if (active) setLocalFailure(workspaceFailure(error, "storage"));
      },
    );
    return () => {
      active = false;
    };
  }, [connection, channelId, parentId, inaccessible, state.root, reader]);
  const root =
    !inaccessible &&
    candidate?.channelId === post.channelId &&
    candidate.id === (post.rootId ?? post.id) &&
    candidate.rootId === null
      ? candidate
      : null;
  const canReply =
    root !== null &&
    root.type !== "burn_on_read" &&
    root.type !== "system_fake_parent_deleted";
  const contentRef = useRef<HTMLDivElement>(null);
  const wantedFocus = inboxWindow?.restoreFocus
    ? retained?.place.focus
    : readyReader
      ? readingWindow?.retained?.place.focus
      : undefined;
  useLayoutEffect(() => {
    const field = contentRef.current;
    if (!field || !wantedFocus) return;
    const target =
      wantedFocus.kind === "reply"
        ? field.querySelector<HTMLElement>(
            `[data-post-id="${CSS.escape(wantedFocus.id)}"]`,
          )
        : field.querySelector<HTMLElement>(
            wantedFocus.kind === "editor" ? "textarea" : ".thread-feed",
          );
    (target ?? field.querySelector<HTMLElement>(".thread-feed"))?.focus({
      preventScroll: true,
    });
  }, [wantedFocus]);
  const manualCheck =
    manual?.status === "unknown" || manual?.status === "checked";
  const needsCheck = Boolean(review || manualCheck);
  let statusText: string | undefined = readFailed
    ? threadInboxCopy[locale].readError
    : undefined;
  if (manual?.status === "offline") statusText = text.personalOffline;
  if (manual?.status === "refused") statusText = text.personalRefused;
  if (needsCheck) {
    const checked =
      manual?.status === "checked"
        ? manual.mark
        : review?.kind === "observed"
          ? review.mark
          : undefined;
    statusText = checking
      ? text.viewChecking
      : missingMembership
        ? text.viewCheckedMissing
        : !checked
          ? text.viewUnconfirmed
          : checked.unreadReplies
            ? text.viewCheckedUnread
            : text.viewCheckedRead;
  }
  function beginReply() {
    const feed = feedRef.current;
    const pane = feed?.getScrollPane();
    const mayFollow = pane && trackTimelineReader(pane);
    return (postId: string, pendingId?: string) => {
      following?.acceptedReply();
      if (feed && feed === feedRef.current && mayFollow?.())
        feed.showAcceptedReply(postId, pendingId);
    };
  }
  const outgoing = useConversationOutgoing({
    connection,
    userId,
    channelId: post.channelId,
    rootId: post.rootId ?? post.id,
    history,
    placement:
      state.down.status === "end" ||
      (reader.pendingTailCursor() !== undefined && !hasPageRetry(state.down))
        ? "timeline"
        : "afterGap",
    locale,
    enabled: canReply,
    beginReply,
    sessionIssue,
  });
  // Only inline sends can be the visible end. A reply after a real gap
  // lives in afterGap, so the jump stays available there.
  const outgoingState = outgoing.messages.at(-1)?.outgoing?.state.kind;
  const liveRows =
    own && !deletedRoot
      ? retainPostRows(outgoing.messages, own.readings, {
          route: own.route,
          surface: "thread",
          channelId: post.channelId,
          rootId: reader.rootId,
        })
      : outgoing.messages;
  const messages = deletedRoot ? [] : [...liveRows, ...outgoing.afterGap];
  const query = {
    ids: inaccessible
      ? []
      : [
          ...new Set(
            [
              ...(root ? eventProfileIds(root) : []),
              ...(state.earlier?.replies.flatMap(eventProfileIds) ?? []),
              ...state.replies.flatMap(eventProfileIds),
            ].filter((id) => !author(id)),
          ),
        ],
    usernames: [],
  };
  const profiles = useWorkspaceProfiles(
    connection,
    query,
    online,
    sessionIssue,
    state.savedAuthorsPrepared,
  );
  const resolve = useCallback(
    (id: string) => {
      const person = profiles.profiles[id];
      return (
        author(id) ??
        (person && {
          name: teammateName(person, nameFormat),
          profile: person,
          isBot: person.isBot,
        })
      );
    },
    [profiles.profiles, author, nameFormat],
  );
  const time = useTimelinePostFormat(locale);
  const { titleDate } = time;
  const hour12 = time.clock.resolvedOptions().hour12 === true;
  const live = useLiveUnread(liveUnread, outgoing.messages);
  const divider =
    firstUnread ?? (waitingForEarlierUnread ? undefined : live.marker);
  useLayoutEffect(() => {
    if (state.unavailable) liveUnread?.denyAccess();
  }, [liveUnread, state.unavailable]);
  const viewport = useMemo(
    () => ({
      get current() {
        return feedRef.current?.getScrollPane() ?? null;
      },
      fitBeforePaint(inset: HTMLElement | null) {
        feedRef.current?.fitBeforePaint(inset);
      },
    }),
    [feedRef],
  );
  // Only a blocking mark lookup belongs to the saved history status.
  // Permalinks can read their page independently of the mark.
  const markFailure = waitingForMark ? retryObservation : undefined;
  const rootFailure = !hasAvailableRoot ? inboxWindow?.retryRoot : undefined;
  const rootStorageFailure = !!rootFailure && inboxWindow?.rootStorageFailure;
  const [retryingOpening, setRetryingOpening] = useState<Reader>();
  const check = state.refreshFailure;
  const pageFailed =
    state.up.status === "error" || state.down.status === "error";
  // The mark and root can finish in either order. Wait for both before
  // offering another attempt, even if the first one has already failed.
  const openingPending =
    (waitingForMark && !markFailure) || inboxWindow?.opening;
  const checkingOpening =
    retryingOpening === reader &&
    online &&
    (openingPending || (!markFailure && !rootFailure)) &&
    !check &&
    refreshed !== reader;
  useEffect(() => {
    if (retryingOpening && !checkingOpening) setRetryingOpening(undefined);
  }, [retryingOpening, checkingOpening]);
  const showCheck = !!(check || markFailure || rootFailure || checkingOpening);
  const refreshStatus = useMemo(
    () =>
      showCheck
        ? {
            failure: {
              viewport,
              storage: check?.storage ?? !!rootStorageFailure,
              // Only the opening request ends this retry. A separate local
              // page can fail at either edge while the opening is pending.
              busy: checkingOpening ? reader.signal : check?.busy,
              retry: () => {
                if (markFailure || rootFailure) {
                  setRetryingOpening(reader);
                  markFailure?.();
                  rootFailure?.();
                } else void reader.retryRefresh();
              },
            },
          }
        : { refreshed: viewport },
    [
      showCheck,
      check,
      checkingOpening,
      markFailure,
      rootFailure,
      rootStorageFailure,
      reader,
      viewport,
    ],
  );
  const playedSelectionMotion = useRef(false);
  const offset = reader.hasStoredWindow
    ? undefined
    : inboxWindow?.selectionOffset;
  const firstReplyPageIds = state.firstReplyPageIds;
  const checkedBoundaries =
    state.up.status !== "loading" && state.down.status !== "loading";
  const freshWindow =
    online &&
    reader.hasReadPage() &&
    root !== null &&
    (firstReplyPageIds !== undefined || checkedBoundaries);
  useLayoutEffect(() => {
    const feed = feedRef.current;
    if (
      !feed ||
      !freshWindow ||
      offset === undefined ||
      playedSelectionMotion.current
    )
      return;
    playedSelectionMotion.current = true;
    if (!firstReplyPageIds) return;
    const direction = offset < 0 ? "down" : offset > 0 ? "up" : "neutral";
    return feed.playSelectionMotion(direction, firstReplyPageIds);
  }, [feedRef, freshWindow, firstReplyPageIds, offset]);
  if (inaccessible && !deletedRoot)
    return (
      <p className="timeline-empty" role="alert">
        {inaccessible === "limited" ? text.limited : text.unavailable}
      </p>
    );
  const replyCount =
    root?.threadSummary?.replyCount ??
    (post.rootId ? preparedRoot : published)?.threadSummary?.replyCount ??
    inboxWindow?.replyCount;
  const visibleReplyCount = collapsedThreads
    ? messages.filter(({ id, outgoing }) => {
        if (outgoing)
          return (
            outgoing.state.kind === "sending" ||
            outgoing.state.kind === "delivered"
          );
        const reading = own?.readings.get(id);
        return reading?.kind !== "deleted" && reading?.kind !== "unavailable";
      }).length
    : 0;
  // The summary covers unloaded replies and can lag behind visible replies.
  const shownReplyCount =
    replyCount !== undefined || reader.canInferReplyCount()
      ? Math.max(replyCount ?? 0, visibleReplyCount)
      : 0;
  if (
    post.rootId &&
    (!root || waitingForContext) &&
    !deletedRoot &&
    (online || waitingForContext) &&
    !localFailure &&
    !reader.hasReadPage() &&
    state.up.status !== "error" &&
    state.down.status !== "error" &&
    !retryObservation
  )
    return (
      <ReplyOpening
        locale={locale}
        online={online}
        typing={!!connection.incomingTyping}
      />
    );
  // A disconnected page is readable context, not proof of continuity. Use
  // the header for its refresh. Even a hidden inline loader moves the last
  // linked reply when the first signed page removes it.
  const hasSavedContext =
    reader.hasStoredWindow || Boolean(state.earlier?.replies.length);
  const firstRead = !deletedRoot && online && !hasSavedContext;
  const waitingAroundReply =
    firstRead &&
    !reader.hasReadPage() &&
    post.rootId &&
    state.replies.length === 1 &&
    state.replies[0].id === post.id &&
    initialReplyRead(state.up) &&
    initialReplyRead(state.down);
  // An explicit retry owns its progress and keyboard focus even when
  // the first page failed before any replies could be displayed.
  const waitingForReplies =
    firstRead &&
    state.replies.length === 0 &&
    !retryingPage(state.up) &&
    !retryingPage(state.down) &&
    (waitingForMark ||
      (!reader.hasReadPage() && state.up.status === "ready") ||
      inboxWindow?.opening ||
      state.up.status === "loading" ||
      state.down.status === "loading");
  const replyComposer =
    canReply || deletedRoot
      ? renderComposer(
          reader.rootId,
          reader,
          beginReply,
          deletedRoot || undefined,
          resolve,
        )
      : null;
  const canPageRemote = online && mayOpen;
  // Both checks can fail independently. Keep their keyed actions together
  // below the saved start so one failure cannot displace the other retry.
  const afterStart = savedStart && !state.earlier && hasPageRetry(state.up);
  const context = state.earlier?.replies ?? [];
  // The initial check already owns the page. Only move its status to
  // the header when both fragments are readable. The reader keeps the
  // boundary until the pages join, including for read receipts.
  const linkCheck =
    state.earlier && initialReplyRead(state.up) && !reader.hasLocalEdge("up")
      ? canPageRemote &&
        !waitingForMark &&
        !showCheck &&
        !pageFailed &&
        context.length &&
        liveRows.length
        ? "header"
        : "inline"
      : undefined;
  const earlierEdge = !holdOlder && !waitingForReplies && (
    <ThreadEdge
      key="earlier-replies"
      linkCheck={linkCheck}
      gap={
        !!state.earlier ||
        !!afterStart ||
        (!!showStart &&
          !!post.rootId &&
          state.up.status === "loading" &&
          state.up.initial &&
          state.down.status !== "loading")
      }
      reader={reader}
      direction="up"
      hold={openingPreview !== undefined}
      edge={state.up}
      online={online && !waitingForMark}
      canPageRemote={canPageRemote}
      locale={locale}
    />
  );
  const boundaries = new Map<number, ReactNode>();
  if (context.length) boundaries.set(context.length, earlierEdge);
  if (!waitingForReplies && !deletedRoot)
    boundaries.set(context.length + liveRows.length, [
      afterStart && earlierEdge,
      <ThreadEdge
        key="reply-window-boundary"
        reader={reader}
        direction="down"
        edge={state.down}
        online={online && !waitingForMark}
        canPageRemote={canPageRemote}
        locale={locale}
        gap={outgoing.afterGap.length > 0}
      />,
    ]);
  function renderReply(row: TimelineDayPost, hasContinuation: boolean) {
    return (
      <div key={articleKey(row.post)} className="thread-reply">
        {row.post.id === divider && (
          <LiveUnreadDivider language={locale} thread />
        )}
        <TimelinePost
          {...row}
          hasContinuation={hasContinuation}
          addressed={row.post.id === post.id}
          focusable
          inThread
          threadInbox={Boolean(inboxWindow)}
          locale={locale}
          time={time.clock}
          menuDate={time}
          titleDate={titleDate}
          author={resolve}
          ownName={outgoing.ownName}
        />
      </div>
    );
  }
  const content = (
    <PublishedMentionChannel
      channelId={post.channelId}
      enabled={!inaccessible && !deletedRoot}
    >
      <div
        className="thread-window"
        data-hour12={hour12 || undefined}
        ref={contentRef}
        onFocusCapture={
          readingWindow
            ? ({ target }) => {
                if (!(target instanceof HTMLElement)) return;
                const id = target.closest<HTMLElement>(
                  ".thread-reply [data-post-id]",
                )?.dataset.postId;
                if (id) focusRef.current = { kind: "reply", id };
                else if (target instanceof HTMLTextAreaElement)
                  focusRef.current = { kind: "editor" };
                else if (target.matches(".thread-feed"))
                  focusRef.current = { kind: "feed" };
              }
            : undefined
        }
      >
        {online &&
          hasSavedContext &&
          !inaccessible &&
          !deletedRoot &&
          !localFailure &&
          (!check ||
            reader.hasLocalEdge(check.direction) ||
            !hasPageRetry(state[check.direction])) &&
          (showCheck || (refreshed === reader && reader.hasCheckedOpening()) ? (
            <ThreadRefreshing status={refreshStatus} />
          ) : (
            refreshed !== reader &&
            !pageFailed && (
              <ThreadRefreshing
                checkingLink={linkCheck === "header" ? state.up : undefined}
              />
            )
          ))}
        <ThreadFeed
          olderRetryAfter={afterStart ? state.replies.at(-1)?.id : undefined}
          paneVisible={paneVisible}
          onJumpToLatest={onJumpToLatest}
          restoreLinkFocus={restoreLinkFocus}
          ownsRoute={menu?.ownsRoute}
          ref={feedRef}
          reader={reader}
          online={online}
          locale={locale}
          measureEnd={pendingEnd || (boundedLink && !linkedEnd)}
          onEnd={
            ((pendingEnd ||
              lastViewedAt !== undefined ||
              (boundedLink && liveReply)) &&
              confirmView) ||
            uncertainty?.action === "auto"
              ? setReached
              : undefined
          }
          releaseOlder={releaseOlder}
          openingPreview={openingPreview}
          membershipAt={lastReplyAt}
          outgoingTail={
            outgoingState === "sending" || outgoingState === "delivered"
          }
          timeZone={time.timeZone}
          dialogOrigin={dialogOrigin}
          focusedId={
            inboxLink?.id ??
            (post.rootId && !returningToLink ? post.id : undefined)
          }
          arrivalRequest={inboxLink ?? arrivalRequest}
          firstUnread={firstUnread}
          placeOpeningAtEnd={placeOpeningAtEnd}
          newOpeningUnread={newOpeningUnread}
          canPageRemote={canPageRemote}
          waitingForMark={checkingOpeningMark}
          openingAtUnread={openingBoundary !== undefined}
          checkingSavedUnread={
            openingBoundary !== undefined &&
            reader.hasStoredWindow &&
            refreshed !== reader
          }
          liveUnread={liveUnread}
          retainedPlace={
            post.rootId || retained?.place.pendingUnread
              ? undefined
              : retained?.place
          }
          replyCount={collapsedThreads ? shownReplyCount : replyCount}
          messages={messages}
          state={state}
          label={text.replies}
        >
          {deletedRoot && (
            <div className="thread-root thread-root-deleted">
              {ownRoot?.kind === "deleted" ||
              ownRoot?.kind === "unavailable" ? (
                <TimelinePost
                  {...timelinePostRevision(ownRoot.post, own, "thread")}
                  inThread
                  threadInbox={Boolean(inboxWindow)}
                  locale={locale}
                  time={time.clock}
                  menuDate={time}
                  titleDate={titleDate}
                  author={resolve}
                />
              ) : (
                <p className="panel-text--secondary" role="status">
                  {draftCopy[locale].deletedRoot}
                </p>
              )}
            </div>
          )}
          {!deletedRoot && !online && (
            <p className="timeline-status" role="status">
              {workspace.offlineEmpty}
            </p>
          )}
          {root && showStart && (
            <div className="thread-root">
              {firstUnread === root.id && (
                <LiveUnreadDivider language={locale} thread />
              )}
              <TimelinePost
                {...timelinePostRevision(root, own, "thread")}
                inThread
                threadInbox={Boolean(inboxWindow)}
                locale={locale}
                time={time.clock}
                menuDate={time}
                titleDate={titleDate}
                author={resolve}
              />
            </div>
          )}
          {!deletedRoot && !root && !online && (
            <p className="timeline-empty">
              {localFailure === "storage" ? workspace.storage : text.noRoot}
            </p>
          )}
          {!deletedRoot &&
            showStart &&
            collapsedThreads &&
            shownReplyCount > 0 && (
              <p className="thread-count">
                {formatReplyCount(shownReplyCount, locale)}
              </p>
            )}
          {firstRead && markFailure ? (
            <PanelState
              variant="error"
              role="alert"
              message={workspace.network}
              action={
                <PanelRetry ref={restoreRetryFocus} onClick={markFailure}>
                  {workspace.retry}
                </PanelRetry>
              }
            />
          ) : (
            waitingForReplies && (
              <ReadingPaneLoading message={workspace.loadingHistory} />
            )
          )}
          {state.earlier && state.earlier.up.status !== "end" && (
            <PageEdge
              surface="history"
              description={text.up}
              announce={false}
            />
          )}
          {!state.earlier && !afterStart && earlierEdge}
          {outgoing.localNotice}
          <OutgoingRecoveryActions value={outgoing.recoveryActions}>
            <TimelineDays
              notices={personal.feed}
              surface="thread"
              messages={context.length ? [...context, ...messages] : messages}
              locale={locale}
              author={resolve}
              groupStarts={new Set([divider])}
              unknownDate={text.unknownDate}
              boundaries={boundaries}
            >
              {renderReply}
            </TimelineDays>
          </OutgoingRecoveryActions>
          {waitingAroundReply && (
            <ReadingPaneLoading message={workspace.loadingHistory} />
          )}
          {!deletedRoot &&
            state.root &&
            state.up.status === "end" &&
            state.down.status === "end" &&
            !outgoing.messages.length && (
              <p className="timeline-empty">{text.empty}</p>
            )}
        </ThreadFeed>
        {!inaccessible && !deletedRoot && (
          <HistoricalPrivateMessage notices={personal.nearby} locale={locale} />
        )}
        {!deletedRoot && (
          <LiveUnreadStatus language={locale} count={live.count} thread />
        )}
        {!deletedRoot && (
          <span className="post-action-announcement" role="status">
            {manual?.status === "writing"
              ? text.personalWriting
              : manual?.status === "confirmed" && manual.postId
                ? text.personalConfirmed
                : ""}
          </span>
        )}
        {!deletedRoot && statusText && (
          <div className="thread-view-status">
            <span role={needsCheck || manual ? "status" : "alert"}>
              <span>{statusText}</span>
              {review?.kind === "observed" &&
                readVisit?.getUncertainty()?.action === "auto" && (
                  <small> {text.personalLate}</small>
                )}
            </span>
            {(needsCheck || readFailed) && (
              <button
                aria-busy={checking}
                aria-disabled={checking}
                ref={attachReadAction}
                type="button"
                onClick={() => {
                  if (needsCheck) void verifyView();
                  else retryRead.current?.();
                }}
              >
                {needsCheck ? text.viewCheck : workspace.retry}
              </button>
            )}
          </div>
        )}
        {canReply &&
          hasAvailableRoot &&
          controlsHost &&
          reading &&
          createPortal(
            <ThreadActions
              placement="header"
              action={mayOpen ? commandAction : undefined}
              commands={{
                account: connection,
                reads: reading.account,
                teamId,
                sessionIssue,
              }}
              root={root}
              replyCount={replyCount}
              lastReplyAt={root.threadSummary?.lastReplyAt}
              model={reading.inbox}
              online={online}
              compact={reading.compact}
              locale={locale}
              currentLastReply={() => {
                const snapshot = reader.getSnapshot();
                return snapshot.down.status === "end"
                  ? snapshot.replies.at(-1)
                  : undefined;
              }}
              status={reading.status}
            />,
            controlsHost,
          )}
        {canReply && mayOpen && following && controlsHost && (
          <ThreadFollowButton
            control={following}
            host={controlsHost}
            locale={locale}
            online={online}
          />
        )}
        {canReply && (
          <OwnPostDeleteUpdates
            channelId={post.channelId}
            rootId={reader.rootId}
            language={locale}
          />
        )}
        {(canReply || deletedRoot) &&
          (readingWindow ? (
            <div
              className="thread-composer-frame"
              ref={composerRef}
              style={
                retained?.place.composerHeight
                  ? ({
                      "--retained-composer-height": `${retained.place.composerHeight}px`,
                    } as CSSProperties)
                  : undefined
              }
            >
              {replyComposer}
            </div>
          ) : (
            replyComposer
          ))}
      </div>
    </PublishedMentionChannel>
  );
  return (
    <ThreadMentionAuthors
      value={
        inaccessible || deletedRoot
          ? null
          : {
              id: reader.rootId,
              channelId: post.channelId,
              people: () =>
                threadAuthors(
                  [...(root ? [root] : []), ...context, ...state.replies],
                  userId,
                  (id) => {
                    const profile = resolve(id)?.profile;
                    return profile && "username" in profile
                      ? profile
                      : undefined;
                  },
                ),
            }
      }
    >
      {content}
    </ThreadMentionAuthors>
  );
}

function nearbyThreadEdge(pane: Element, direction: Direction) {
  const marker = pane.querySelector(`[data-thread-edge="${direction}"]`);
  return marker ? timelinePageReach(pane, direction, marker) : undefined;
}

// Keep one fully hidden reply beyond the viewport. Without that buffer a
// tall pane can intersect the opposite edge immediately after restoration.
function localWindowCapacity(
  pane: Element,
  reader: Reader,
  direction: Direction,
) {
  // Measure again at publication. The user may have moved away while
  // SQLite was reading, including after an intersection at the boundary.
  const position = nearbyThreadEdge(pane, direction);
  if (!position) return 0;
  const { atEdge } = position;
  const view = pane.getBoundingClientRect();
  const { replies } = reader.getSnapshot();
  const overlap = localThreadWindowLimit / 2;
  // Find the shortest prefix (or suffix) that covers the viewport and
  // one hidden reply. Only grow beyond the normal overlap at the edge.
  let low = overlap;
  let high = Math.max(overlap, replies.length);
  while (low < high) {
    const keep = low === overlap ? overlap : Math.floor((low + high) / 2);
    const boundary = direction === "up" ? replies[keep - 1] : replies.at(-keep);
    if (!boundary) return 0;
    const row = pane
      .querySelector(
        `.thread-reply [data-post-id="${CSS.escape(boundary.id)}"]`,
      )
      ?.closest(".thread-reply");
    if (!row) return 0;
    const box = row.getBoundingClientRect();
    if (direction === "up" ? box.top >= view.bottom : box.bottom <= view.top)
      high = keep;
    else if (!atEdge) return 0;
    else low = keep + 1;
  }
  return low + localThreadWindowLimit;
}

function approachThreadEdge(
  pane: HTMLElement,
  reader: Reader,
  direction: Direction,
  online: boolean,
) {
  if (reader.getSnapshot()[direction].status !== "ready") return;
  if (!reader.hasLocalEdge(direction)) {
    if (online && nearbyThreadEdge(pane, direction)?.remote)
      void reader.more(direction);
    return;
  }
  reader.prepareLocal(direction);
  // Only actual reader movement can advance early. Restoring an anchor may
  // put the opposite edge nearby, but it does not reverse reading direction.
  const capacity = () => localWindowCapacity(pane, reader, direction);
  if (capacity()) void reader.more(direction, capacity);
}

function retryingPage(edge: WindowState[Direction]) {
  return edge.status === "loading" && !!edge.retrying;
}

function hasPageRetry(edge: WindowState[Direction]) {
  return edge.status === "error" || retryingPage(edge);
}

function initialReplyRead(edge: WindowState[Direction]) {
  return edge.status === "loading" && edge.initial && !edge.retrying;
}

function ThreadEdge({
  reader,
  direction,
  edge,
  online,
  canPageRemote,
  locale,
  gap = false,
  linkCheck,
  hold = false,
}: {
  linkCheck?: "header" | "inline";
  hold?: boolean;
  reader: Reader;
  direction: Direction;
  edge: WindowState[Direction];
  online: boolean;
  canPageRemote: boolean;
  locale: EntryLanguage;
  gap?: boolean;
}) {
  const marker = useRef<HTMLDivElement>(null);
  const [manual, setManual] = useState(false);
  const text = copy[locale];
  // The queued-reply gap replaces the silent marker with a control.
  // Observe the new element even if the local cursor is unchanged.
  const local = reader.hasLocalEdge(direction)
    ? gap
      ? "gap"
      : "contiguous"
    : undefined;
  const capacity = useCallback(() => {
    const pane = marker.current?.closest(".thread-feed");
    return pane ? localWindowCapacity(pane, reader, direction) : 0;
  }, [reader, direction]);
  const pendingTail =
    direction === "down" ? reader.pendingTailCursor() : undefined;
  useEffect(() => {
    if (canPageRemote && pendingTail !== undefined) void reader.more("down");
  }, [canPageRemote, pendingTail, reader]);
  // The initial intersection may have joined the opening check. Observe
  // again when it fails, so a still-visible local page can resume.
  const { refreshFailure, checkingLocal } = reader.getSnapshot();
  const localFailure =
    local && refreshFailure?.direction === direction
      ? refreshFailure
      : undefined;
  const checking = checkingLocal === direction || !!localFailure?.busy;
  // A signed opening replaces the provisional SQLite cursors. Warm the
  // only continuation once the opening settles, or on first movement.
  const warm =
    local &&
    (!online || reader.hasReadPage()) &&
    reader.getSnapshot()[direction === "up" ? "down" : "up"].status === "end";
  useEffect(() => {
    const target = marker.current;
    if (
      hold ||
      localFailure?.busy ||
      pendingTail !== undefined ||
      (!canPageRemote && !local) ||
      edge.status !== "ready" ||
      !target
    )
      return;
    if (warm) reader.prepareLocal(direction);
    const root = target.closest(".thread-feed");
    let active = true;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!active || marker.current !== target) return;
        const last = entries.at(-1);
        if (!last) return;
        // A fresh observer reports the same visible edge after publication.
        // Only a real exit and re-entry can start another signed page here.
        // Explicit actions and scrolling toward the edge still work.
        const held = reader.holdSignedEdge(
          direction,
          entries.every((entry) => entry.isIntersecting),
        );
        setManual(held && !local);
        if (!last.isIntersecting || (held && !local)) return;
        if (!local || capacity())
          void reader.more(direction, local ? capacity : undefined);
      },
      { root },
    );
    observer.observe(target);
    return () => {
      active = false;
      observer.disconnect();
    };
  }, [
    canPageRemote,
    local,
    capacity,
    edge.status,
    direction,
    reader,
    pendingTail,
    hold,
    warm,
    localFailure,
  ]);
  if (
    edge.status === "end" ||
    edge.status === "restricted" ||
    (pendingTail !== undefined && !hasPageRetry(edge))
  )
    return null;
  // An initial read around an available post can have two requests.
  // Only an actual gap needs an inline progress indicator.
  if (!gap && initialReplyRead(edge)) return null;
  const failed = edge.status === "error";
  // A manual retry keeps its focusable edge mounted until focus can move
  // to the adjacent reply or back to the retry button.
  if (linkCheck === "header" || (local === "contiguous" && !hasPageRetry(edge)))
    return <div ref={marker} aria-hidden="true" data-thread-edge={direction} />;
  const loading = edge.status === "loading" && (!local || !!edge.retrying);
  const description = failed
    ? historyPageError(
        locale,
        gap && pendingTail === undefined
          ? text.gapError
          : direction === "up"
            ? text.upError
            : text.downError,
        edge.reason,
      )
    : gap
      ? text.gap
      : text[direction];
  return (
    <HistoryPageEdge
      marker={marker}
      direction={direction}
      locale={locale}
      description={description}
      request={loading ? edge : undefined}
      failed={failed}
      action={
        failed ||
        (gap && local) ||
        ((gap || (manual && !local)) &&
          canPageRemote &&
          !linkCheck &&
          (edge.status === "ready" || loading))
          ? {
              label: text.more,
              busy: edge.status === "loading" || checking,
              run: () => {
                if (failed)
                  void reader.retry(direction, local ? capacity : undefined);
                else void reader.more(direction, local ? capacity : undefined);
              },
            }
          : undefined
      }
    />
  );
}

type FeedProps = {
  restoreLinkFocus?: Props["restoreLinkFocus"];
  olderRetryAfter?: string;
  paneVisible: boolean;
  onJumpToLatest?: () => void;
  ownsRoute?: () => boolean;
  reader: Reader;
  online: boolean;
  locale: EntryLanguage;
  measureEnd?: boolean;
  onEnd?: (id: string | undefined) => void;
  openingPreview?: { postId?: string };
  releaseOlder?: () => void;
  membershipAt?: number;
  outgoingTail: boolean;
  messages: readonly TimelineMessage[];
  timeZone?: string;
  state: WindowState;
  focusedId?: string;
  dialogOrigin?: HTMLElement;
  arrivalRequest?: number | { id: string };
  firstUnread?: string;
  placeOpeningAtEnd: boolean;
  newOpeningUnread: boolean;
  canPageRemote: boolean;
  waitingForMark: boolean;
  openingAtUnread: boolean;
  checkingSavedUnread: boolean;
  liveUnread?: LiveUnread;
  retainedPlace?: ThreadReadingPlace;
  replyCount?: number;
  label: string;
  children: ReactNode;
};
type FeedPlace = ThreadReadingPlace & {
  fragment?: ReadingFragment;
  manualGap?: boolean;
};

// React can commit between a resize and its observer delivery. Both paths
// must honor the same reading anchor. New replies have their own policy.
function followsThreadResize(place: FeedPlace) {
  return place.atEnd && !place.manualGap;
}

type FeedSnapshot = {
  focused?: HTMLElement;
  revealUnread?: () => void;
  receipt?: ReturnType<typeof captureReceiptPosition>;
  jumpFocused: boolean;
  rootFocused: boolean;
  followsReply: boolean;
  openingAnchor?: {
    id: string;
    offset: number;
    preview?: true;
    contentInset?: number;
  };
  place: FeedPlace;
  edge?: Direction;
  postFocus?: ReturnType<typeof captureTimelineDayFocus>;
};

type JumpState = { jump: "idle" | "loading" | "failed" };

function atThreadEnd(pane: HTMLElement) {
  return (
    pane.hasAttribute("data-reading-end") &&
    isReadingVisible(pane) &&
    pane.scrollHeight - pane.clientHeight - pane.scrollTop < 8
  );
}

export class ThreadFeed extends Component<FeedProps, JumpState> {
  state: JumpState = { jump: "idle" };

  static getDerivedStateFromProps(
    { state, membershipAt }: FeedProps,
    { jump }: JumpState,
  ): JumpState | null {
    // Background paging can reach the same destination after a jump fails.
    return jump === "failed" &&
      isLatestThreadWindow(state, knownThreadEnd(state, membershipAt))
      ? { jump: "idle" }
      : null;
  }

  private readonly jumpButton = createRef<HTMLButtonElement>();
  private jumping?: AbortController;
  private lastSavedReply?: string;
  private moveToEnd = () => {
    const pane = this.pane.current;
    if (!pane) return;
    setTimelineScrollTop(pane, pane.scrollHeight);
    if (document.activeElement === this.jumpButton.current)
      pane.focus({ preventScroll: true });
    this.rememberPlace();
    this.observeUnread();
  };
  private get lastReplyAt() {
    return knownThreadEnd(this.props.state, this.props.membershipAt);
  }
  hasRoot() {
    return Boolean(
      this.pane.current?.querySelector(".thread-root [data-post-id]"),
    );
  }
  beginLink() {
    if (typeof this.props.arrivalRequest === "object")
      this.cancelLinkPosition();
    if (!this.jumping) return;
    this.jumping.abort();
    this.jumping = undefined;
    this.setState({ jump: "idle" });
  }
  private jumpToLatest = async () => {
    if (this.jumping) return;
    this.props.onJumpToLatest?.();
    this.markUserScroll();
    const { state, reader, online } = this.props;
    const last = state.replies.at(-1);
    if (
      last &&
      isLatestThreadWindow(state, this.lastReplyAt) &&
      (!online || reader.isReplyVerified(last.id))
    ) {
      this.moveToEnd();
      return;
    }
    const current = new AbortController();
    this.jumping = current;
    this.setState({ jump: "loading" });
    const loaded = await reader.jumpToLatest(
      current.signal,
      online,
      () => this.props.membershipAt,
    );
    if (this.jumping !== current) return;
    this.jumping = undefined;
    const cancelled = current.signal.aborted || reader !== this.props.reader;
    if (loaded && !cancelled && !online)
      this.lastSavedReply = reader.getSnapshot().replies.at(-1)?.id;
    this.setState(
      { jump: loaded || cancelled ? "idle" : "failed" },
      loaded && !cancelled ? this.moveToEnd : undefined,
    );
  };
  private readonly frame = createRef<HTMLDivElement>();
  private readonly postTouch = createTimelinePostTouch(
    false,
    () => this.props.ownsRoute,
  );
  private readonly scrollInput = createTimelineScrollInput(
    () => this.markUserScroll(),
    (pane, input) =>
      this.centering.watchGesture(
        pane,
        input,
        this.centering.pending || this.awaitingContext()
          ? this.markUserScroll
          : undefined,
      ),
  );
  private resize?: ResizeObserver;
  private observedBlocks = new Set<Element>();
  private readingPlace?: FeedPlace;
  private savedPreview?: FeedSnapshot["openingAnchor"];
  private confirmedOnReturn?: FeedSnapshot["openingAnchor"];
  private lastViewport?: ReturnType<typeof recordTimelineScroll>;

  private withinReceiptDistance = true;
  // A link may clamp the feed to its end without a reading gesture.
  // Resume normal receipt checks on reader input or a new last reply.
  private linkPositionedEnd?: string;
  holdLinkEnd = (lastId?: string) => {
    this.linkPositionedEnd = lastId;
  };
  private followOnReturn = false;

  private rememberPlace = () => {
    const pane = this.pane.current;
    if (!pane?.clientHeight || !isReadingVisible(pane)) return;
    const clamped =
      this.lastCorrection?.clamped &&
      this.lastCorrection.top === pane.scrollTop;
    if (!clamped || !this.lastViewport)
      this.withinReceiptDistance = withinThreadReceiptDistance(pane);
    this.lastViewport = recordTimelineScroll(
      pane,
      clamped ? this.lastViewport?.withinFollowDistance : undefined,
    );
    this.followOnReturn =
      this.props.state.down.status === "end" &&
      this.lastViewport.withinFollowDistance;
    if (this.lastCorrection?.top !== pane.scrollTop) {
      this.lastCorrection = undefined;
      this.readingPlace = this.capturePlace() ?? undefined;
    }
    this.rememberPreview(pane);
  };

  private rememberPreview(pane: HTMLElement) {
    // A covered WebView may suspend layout before the divider arrives.
    const id = this.props.openingPreview?.postId;
    this.savedPreview =
      id && this.readingPlace
        ? this.previewAnchor(pane, id, this.readingPlace)
        : undefined;
  }

  private watchContent(pane: HTMLElement) {
    if (this.resize)
      this.observedBlocks = observeTimelineContent(
        this.resize,
        this.observedBlocks,
        pane,
        ".thread-reply, [data-published-card]",
      );
  }
  private insetElement: HTMLElement | null = null;
  private readingInset = 0;
  private restoreLayout = (
    size?: Pick<DOMRectReadOnly, "width" | "height">,
    retained?: FeedPlace,
  ) => {
    const pane = this.pane.current;
    if (!pane) return;
    let place = retained ?? this.currentPlace();
    const inset = this.insetElement?.offsetHeight ?? 0;
    const change = inset - this.readingInset;
    this.readingInset = inset;
    // The fallback row moves the origin as well as shortening the feed.
    // Rebase the saved row and any nested card exactly once in layout pixels.
    if (change && place) {
      const fragment = place.fragment;
      place = {
        ...place,
        // The follow tolerance is for arriving replies. A status row
        // must preserve even a small gap the reader left at the end.
        atEnd: place.atEnd && withinEndDistance(pane, 0),
        top: Math.max(0, place.top + change),
        offset: (place.offset ?? 0) - change,
        fragment: fragment && {
          ...fragment,
          parts: fragment.parts.map(({ node, offset }) => ({
            node,
            offset: offset - change,
          })),
        },
      };
    }
    // The pre-paint fit consumes a status-only resize. Its observer
    // notification can repeat the same size, rounded by CSS zoom.
    const resized =
      size &&
      !change &&
      (!pane.style.height ||
        Math.abs(Number.parseFloat(pane.style.height) - size.height) >= 1 ||
        Math.abs(Number.parseFloat(pane.style.width) - size.width) >= 1);
    if (size?.width && size.height) {
      pane.style.width = `${size.width}px`;
      pane.style.height = `${size.height}px`;
    }
    if (!pane.clientHeight || !isReadingVisible(pane)) return;
    // A first jump adds the return bar above the already mounted feed.
    // Keep the focused target centered when the frame changes height.
    const target =
      resized &&
      typeof this.props.arrivalRequest === "object" &&
      this.openingLink &&
      this.postRow(pane, this.openingLink);
    if (
      target &&
      target === pane.ownerDocument.activeElement &&
      !this.centering.pending
    ) {
      this.lastCorrection = undefined;
      positionTimelineTarget(
        pane,
        target,
        "center",
        threadReplyEntranceY(target),
      );
    } else if (place)
      this.restoreAnchoredPlace(
        pane,
        place,
        this.confirmedOnReturn,
        followsThreadResize(place) &&
          !this.openingLink &&
          this.props.state.down.status === "end",
      );
    this.confirmedOnReturn = undefined;
    this.rememberPlace();
    this.observeUnread();
  };
  fitBeforePaint(inset: HTMLElement | null) {
    this.insetElement = inset;
    if (this.frame.current)
      this.restoreLayout(measureTimelineFrame(this.frame.current));
  }
  private onVisibilityChange = () => {
    const pane = this.pane.current;
    if (!pane) return;
    if (!isReadingVisible(pane)) {
      if (
        (!this.props.openingPreview && !this.clippedUnread) ||
        !pane.clientHeight ||
        !this.lastViewport
      )
        return;
      // The last gesture may have reached the pane before its scroll event.
      const moved =
        !isTimelineScrollPosition(pane, this.lastViewport) &&
        !this.savedPlaceAtOffset(pane);
      if (moved) this.readingPlace = this.capturePlace() ?? undefined;
      // End at the scroll limit cancels automatic placement without moving
      // the leading reply. Revalidate it against the reader's current place.
      if (moved || !this.savedPreview) this.rememberPreview(pane);
      // A resize may have saved the new offset before visibility changed.
      // In either order the preview already includes this pending scroll.
      if (this.savedPreview) observeTimelineOffset(pane);
      return;
    }
    this.restoreLayout(
      this.frame.current ? measureTimelineFrame(this.frame.current) : undefined,
      this.readingPlace,
    );
  };
  private readonly layoutScroll: TimelineLayoutScroll = {
    disclosure: (place) => {
      if (place.pane !== this.pane.current) return;
      restoreDisclosurePosition(place);
      this.lastCorrection = undefined;
      this.rememberPlace();
    },
  };
  private readonly unreadReveal = new UnreadReveal();
  private readonly pane = createRef<HTMLElement>();
  getScrollPane() {
    return this.pane.current;
  }
  private readonly centering = new PostCentering();
  private clearArrival?: () => void;
  private lastArrival?: FeedProps["arrivalRequest"];
  private lastCorrection?: TimelineScrollCorrection;

  private positionOpeningReply = true;
  private placedUnread = false;
  private clippedUnread?: { id: string; range: number };
  private acceptedReply?: { postId: string; pendingId?: string };
  private userNavigated = false;
  isShortOpening() {
    const { state } = this.props;
    const pane = this.pane.current;
    return Boolean(
      this.openingLink &&
        !state.earlier &&
        state.replies.length === 1 &&
        state.up.status === "loading" &&
        state.up.initial &&
        pane &&
        pane.clientHeight > 0 &&
        pane.scrollHeight <= pane.clientHeight,
    );
  }

  cancelLinkPosition() {
    this.centering.cancel();
    this.clearArrival?.();
    this.clearArrival = undefined;
    this.positionOpeningReply = false;
    this.lastCorrection = undefined;
    this.readingPlace = undefined;
  }

  restoreLink(
    origin: PublishedReadingOrigin,
    signal: AbortSignal,
    landed: (notice?: PublishedLinkLanding) => void,
  ) {
    this.acceptedReply = undefined;
    this.holdLinkEnd(this.props.state.replies.at(-1)?.id);
    this.cancelLinkPosition();
    const stop = restoreReadingLink(
      this.frame,
      origin,
      (notice) => {
        signal.removeEventListener("abort", stop);
        landed(notice);
      },
      () => !this.props.reader.hasPost(origin.postId),
    );
    this.clearArrival = () => {
      signal.removeEventListener("abort", stop);
      stop();
    };
    signal.addEventListener("abort", stop, { once: true });
  }

  private markUserScroll = () => {
    this.linkPositionedEnd = undefined;
    this.props.releaseOlder?.();
    this.centering.cancel();
    if (this.openingLink) {
      this.readingPlace = undefined;
      this.lastCorrection = undefined;
    }
    this.savedPreview = undefined;
    this.confirmedOnReturn = undefined;
    this.clippedUnread = undefined;
    this.userNavigated = true;
    this.jumping?.abort();
    this.positionOpeningReply = false;
    this.acceptedReply = undefined;
  };

  playSelectionMotion(direction: SelectionMotion, replyIds: readonly string[]) {
    const pane = this.pane.current;
    if (pane)
      return playThreadSelectionMotion(pane, {
        kind: "replies",
        direction,
        replyIds,
      });
  }

  componentDidMount() {
    const frame = this.frame.current;
    const pane = this.pane.current;
    if (frame && pane) {
      observeTimelineOffset(pane);
      this.restoreLayout(measureTimelineFrame(frame));
      pane.ownerDocument.addEventListener(
        "visibilitychange",
        this.onVisibilityChange,
      );
      this.resize = new ResizeObserver((entries) => {
        syncTimelineExtent(pane);
        this.restoreLayout(
          entries.find((entry) => entry.target === frame)?.contentRect,
        );
      });
      this.resize.observe(frame);
      this.watchContent(pane);
    }
    if (pane && !this.placeOpening(pane, true) && this.props.retainedPlace) {
      const place = this.props.retainedPlace;
      this.restorePlace(
        pane,
        place,
        place.atEnd &&
          this.props.state.down.status === "end" &&
          isReadingVisible(pane),
      );
    }
    this.rememberPlace();
    this.observeUnread();
  }

  private get positionedByLink() {
    return (
      !!this.linkPositionedEnd &&
      this.linkPositionedEnd === this.props.state.replies.at(-1)?.id
    );
  }
  getUnreadReadingPosition() {
    const position = unreadViewportPosition(this.pane.current, "thread");
    return position === "following" && this.positionedByLink
      ? "away"
      : position;
  }

  private observeUnread = () => {
    const { state, liveUnread } = this.props;
    const pane = this.pane.current;
    if (pane) {
      updateEndJump(pane, this.jumpButton.current);
      const last = state.replies.at(-1);
      if (
        this.props.onEnd &&
        !this.jumping &&
        last &&
        (this.userNavigated ||
          (this.props.measureEnd && pane.clientHeight > 0)) &&
        // A temporary range clamp must not turn a saved reading
        // position into an end receipt.
        isLatestThreadWindow(state, this.lastReplyAt) &&
        this.isReceiptEnd()
      )
        this.props.onEnd(last.id);
    }
    if (!liveUnread) return;
    const position = this.getUnreadReadingPosition();
    if (position !== "inactive")
      liveUnread.observeView(
        state.replies,
        state.down.status === "end",
        position === "following",
      );
  };

  showAcceptedReply(postId: string, pendingId?: string) {
    this.centering.cancel();
    this.acceptedReply = { postId, pendingId };
    this.placeAcceptedReply();
  }

  private placeAcceptedReply() {
    const pane = this.pane.current;
    const reply = this.acceptedReply;
    if (!pane || !reply) return;
    const post = `[data-post-id="${CSS.escape(reply.postId)}"]`;
    const pending = reply.pendingId
      ? `,[data-post-id="${CSS.escape(reply.pendingId)}"]`
      : "";
    if (!pane.querySelector(post + pending)) return;
    this.acceptedReply = undefined;
    this.positionOpeningReply = false;
    this.lastCorrection = undefined;
    setTimelineScrollTop(pane, pane.scrollHeight);
    return true;
  }

  private get pendingArrival() {
    const { arrivalRequest } = this.props;
    return arrivalRequest !== undefined && this.lastArrival !== arrivalRequest;
  }

  // Distinguish a position at the end from a specific row. Fall back
  // to the captured anchor if no destination owns the viewport.
  private placeOpening(
    pane: HTMLElement,
    mount: boolean,
    keptId?: string,
  ): "end" | "target" | undefined {
    const { retainedPlace, openingPreview, state } = this.props;
    const action = threadOpeningPosition(this.props, {
      active: this.positionOpeningReply,
      arrival: mount ? !retainedPlace : this.pendingArrival,
      retained: !!retainedPlace,
      placedUnread: this.placedUnread,
      keptId,
    });
    switch (action) {
      case "restore":
        return;
      case "link":
        this.clippedUnread = undefined;
        this.positionOpeningReply = true;
        return this.centerOpeningReply() ? "target" : undefined;
      case "keepUnread":
      case "unread": {
        const marker = pane.querySelector<HTMLElement>("[data-live-unread]");
        if (!marker) return;
        this.placedUnread = true;
        if (action === "keepUnread") return;
        this.landUnread(pane, marker, threadUnreadInset(pane, marker));
        return "target";
      }
      case "preview": {
        if (!state.replies.length) return;
        const target =
          openingPreview?.postId &&
          pane.querySelector<HTMLElement>(
            `[data-post-id="${CSS.escape(openingPreview.postId)}"]`,
          );
        if (target)
          positionTimelineTarget(
            pane,
            target,
            threadPreviewInset(pane, target),
          );
        else setTimelineScrollTop(pane, pane.scrollHeight);
        return target ? "target" : "end";
      }
      case "end":
        this.positionOpeningReply =
          this.props.waitingForMark || this.props.openingAtUnread;
        setTimelineScrollTop(pane, pane.scrollHeight);
        return "end";
    }
  }

  componentWillUnmount() {
    this.unreadReveal.cancel();
    this.jumping?.abort();
    this.jumping = undefined;
    this.pane.current?.ownerDocument.removeEventListener(
      "visibilitychange",
      this.onVisibilityChange,
    );
    this.resize?.disconnect();
    this.centering.cancel();
    this.clearArrival?.();
  }

  private postRow(pane: HTMLElement, id: string) {
    return pane.querySelector<HTMLElement>(
      `[data-post-id="${CSS.escape(id)}"]`,
    );
  }

  private centerOpeningReply() {
    const pane = this.pane.current;
    if (!pane || !this.props.focusedId) return false;
    const row = this.postRow(pane, this.props.focusedId);
    if (!row) return false;
    if (typeof this.props.arrivalRequest === "object")
      this.holdLinkEnd(this.props.state.replies.at(-1)?.id);
    this.clearArrival?.();
    row.focus({ preventScroll: true });
    this.centering.schedule(pane, row, () => {
      observeTimelineOffset(pane);
      this.lastCorrection = undefined;
      positionTimelineTarget(pane, row, "center", threadReplyEntranceY(row));
      this.rememberPlace();
      this.observeUnread();
    });
    this.lastArrival = this.props.arrivalRequest;
    this.clearArrival = showPostArrival(row);
    return true;
  }

  // While a linked reply opens, focus and layout can move the native scroll
  // offset without a gesture. Wheel, touch, keys and scrollbar presses release
  // the link directly, even before the browser delivers the scroll event.
  private get openingLink() {
    return this.positionOpeningReply && this.props.focusedId;
  }

  private awaitingContext({ up, down } = this.props.state) {
    return (
      !!this.openingLink &&
      (up.status === "loading" || down.status === "loading")
    );
  }

  private holdsOpeningPlace(state = this.props.state) {
    const pane = this.pane.current;
    const id = this.openingLink;
    if (!pane || !id || !this.awaitingContext(state)) return false;
    if (focusOutsideTimelinePost(pane, pane.ownerDocument.activeElement, id))
      return false;
    return (
      !this.scrollInput.touching &&
      !this.centering.readerMoved(pane) &&
      this.readingPlace?.id === this.props.focusedId
    );
  }

  private confirmedPreview(
    pane: HTMLElement,
    previous: FeedProps,
    place: FeedPlace,
  ): FeedSnapshot["openingAnchor"] {
    // The divider is inserted between the usual first visible row and
    // the preview. Keep the preview for this commit only, unless clamped.
    const id = previous.openingPreview?.postId;
    if (
      !id ||
      id !== this.props.firstUnread ||
      previous.focusedId ||
      this.props.focusedId ||
      this.props.arrivalRequest !== undefined ||
      this.props.retainedPlace
    )
      return;
    if (!isReadingVisible(pane))
      return this.savedPreview?.id === id ? this.savedPreview : undefined;
    return this.previewAnchor(pane, id, place);
  }

  private previewAnchor(
    pane: HTMLElement,
    id: string,
    place: FeedPlace,
  ): FeedSnapshot["openingAnchor"] {
    if (
      pane.scrollTop <= 0 ||
      (this.positionOpeningReply && isTimelineAtEnd(pane))
    )
      return;
    const row = this.postRow(pane, id);
    if (!row) return;
    const offset = visibleThreadReplyOffset(
      pane,
      row,
      pane.getBoundingClientRect(),
    );
    if (offset === undefined) return;
    const grouped = row.hasAttribute("data-continuation");
    // After a scroll only adjust the reader's own leading anchor. Do not
    // bring the marker back or replace an anchor inside a card.
    if (!this.positionOpeningReply) {
      if (!this.userNavigated || !grouped || place.id !== id || place.fragment)
        return;
    } else if (offset < 0) return;
    return {
      id,
      offset,
      preview: true,
      contentInset: grouped ? replyContentBounds(pane, row)?.inset : undefined,
    };
  }

  getSnapshotBeforeUpdate(previous: FeedProps): FeedSnapshot | null {
    const pane = this.pane.current;
    const focused = document.activeElement;
    const edge =
      focused instanceof HTMLElement && pane?.contains(focused)
        ? focused.closest<HTMLElement>("[data-thread-edge]")?.dataset.threadEdge
        : undefined;
    const place = this.currentPlace(
      Boolean(edge) ||
        previous.replyCount !== this.props.replyCount ||
        previous.state.up.status === "loading",
      previous.state,
    );
    if (!place || !pane) return null;
    const append =
      previous.state.down.status === "end" &&
      this.props.state.down.status === "end"
        ? appendedMessagePosition(
            pane,
            previous.messages,
            this.props.messages,
            compareReplies,
            targetPlatform === "darwin" ? this.followOnReturn : undefined,
          )
        : undefined;
    const arrival =
      this.props.state.newReply?.id !== previous.state.newReply?.id
        ? this.props.state.newReply
        : undefined;
    // The verified page may still end at the old reply while SQLite
    // already includes the next one. Both belong to the same opening.
    // A scroll during verification selects a new anchor even inside the
    // normal follow distance for live arrivals.
    const keepUnread =
      previous.checkingSavedUnread &&
      (this.placedUnread || this.userNavigated) &&
      (arrival?.source === "reopened" || (!arrival && append === "end"));
    const receipt = captureReceiptPosition(
      pane,
      previous.messages,
      this.props.messages,
    );
    // The eight-pixel read tolerance is not permission to move the reader
    // when an existing outgoing row is confirmed.
    const holdReader = receipt && !receipt.atEnd && !append;
    const reading =
      keepUnread || append || holdReader
        ? { ...place, atEnd: !keepUnread && append === "end" }
        : place;
    // Losing DOM focus is not a reading decision. A reader composing
    // at the verified end still follows incoming replies.
    const composing =
      focused instanceof HTMLTextAreaElement &&
      pane.closest(".thread-window")?.contains(focused);
    const keepLink = !!this.openingLink && !composing;
    const followsReply =
      !keepUnread &&
      !keepLink &&
      (append === "end" || Boolean(arrival && reading.atEnd));
    // Keep an explicitly focused post in view before following the tail.
    // A verified append can follow the tail while composing.
    const { focusedId } = previous;
    const opening =
      focusedId &&
      focusedId === this.props.focusedId &&
      (keepLink || this.awaitingContext(previous.state)) &&
      isReadingVisible(pane);
    // Portaled dialogs restore focus to their opener without scrolling.
    const focusOwner =
      opening && previous.dialogOrigin && focused?.closest("dialog[open]")
        ? previous.dialogOrigin
        : focused;
    let openingAnchor: FeedSnapshot["openingAnchor"];
    if (opening) {
      const explicitFocus = focusOutsideTimelinePost(
        pane,
        focusOwner,
        focusedId,
      );
      const row = explicitFocus
        ? explicitFocus.closest<HTMLElement>("[data-post-id]")
        : !followsReply
          ? this.postRow(pane, focusedId)
          : null;
      if (row?.dataset.postId) {
        if (
          !explicitFocus &&
          place.id === focusedId &&
          place.offset !== undefined
        )
          openingAnchor = { id: focusedId, offset: place.offset };
        else {
          const offset = visibleThreadReplyOffset(
            pane,
            row,
            pane.getBoundingClientRect(),
          );
          if (offset !== undefined)
            openingAnchor = { id: row.dataset.postId, offset };
        }
      }
    } else if (!followsReply && !receipt) {
      openingAnchor = this.confirmedPreview(pane, previous, place);
    }
    return {
      revealUnread:
        !previous.firstUnread &&
        this.props.firstUnread &&
        !this.props.focusedId &&
        !previous.focusedId &&
        this.props.arrivalRequest === undefined &&
        !this.props.retainedPlace
          ? this.unreadReveal.capture(
              pane,
              this.props.firstUnread,
              () => previous.paneVisible && this.props.paneVisible,
            )
          : undefined,
      receipt,
      focused:
        this.props.restoreLinkFocus &&
        focused instanceof HTMLElement &&
        pane.contains(focused)
          ? focused
          : undefined,
      jumpFocused: focused === this.jumpButton.current,
      rootFocused: Boolean(
        focusOwner &&
          pane.contains(focusOwner) &&
          focusOwner.closest(".thread-root"),
      ),
      openingAnchor,
      followsReply,
      place: reading,
      edge: edge === "up" || edge === "down" ? edge : undefined,
      postFocus:
        focused instanceof HTMLElement && pane.contains(focused)
          ? captureTimelineDayFocus(
              focused,
              previous.timeZone !== this.props.timeZone,
            )
          : undefined,
    };
  }

  // React commits and ResizeObserver can see the same layout change in either order.
  private savedPlaceAtOffset(pane: HTMLElement, state = this.props.state) {
    const movement = pendingTimelineMovement(pane);
    const samePosition =
      this.lastViewport && isTimelineScrollPosition(pane, this.lastViewport);
    // The browser may have applied the reader's scroll before dispatching its event.
    // Focus can reveal the row before the scheduled center. Explicit input
    // cancels centering first, so that movement still belongs to the reader.
    if (movement && !samePosition && !this.centering.pending) {
      if (this.holdsOpeningPlace(state)) return this.readingPlace;
      this.markUserScroll();
    }
    return samePosition ? this.readingPlace : undefined;
  }

  private currentPlace(
    preserveFirstReply = false,
    state = this.props.state,
  ): FeedPlace | null {
    const pane = this.pane.current;
    if (!pane) return null;
    if (this.readingPlace && !isReadingVisible(pane)) return this.readingPlace;
    const saved = this.savedPlaceAtOffset(pane, state);
    if (!saved) return this.capturePlace(preserveFirstReply);
    if (
      preserveFirstReply &&
      !saved.id &&
      !visibleCardPart(pane, saved.fragment)
    ) {
      const first = this.capturePlace(true);
      if (first?.id) return { ...first, atEnd: saved.atEnd };
    }
    return saved;
  }

  private capturePlace(preserveFirstReply = false): FeedPlace | null {
    const pane = this.pane.current;
    if (!pane) return null;
    const bounds = pane.getBoundingClientRect();
    // The receipt tolerance does not grant permission to follow a resize.
    // Sample the real limit here, even if scroll has not been dispatched.
    const atEnd = atThreadEnd(pane);
    const place: FeedPlace = {
      top: pane.scrollTop,
      atEnd,
      manualGap: atEnd && this.userNavigated && !withinEndDistance(pane, 0),
    };
    // Focus can reveal the row before the first placement frame. That
    // transient offset is not a reading anchor if input cancels placement.
    if (this.openingLink && this.centering.pending) return place;
    const linked = this.openingLink && this.postRow(pane, this.openingLink);
    if (linked) {
      const offset = visibleThreadReplyOffset(pane, linked, bounds);
      if (offset !== undefined)
        return { ...place, id: linked.dataset.postId, offset };
    }
    const root = pane.querySelector<HTMLElement>(".thread-root [data-post-id]");
    if (root) {
      const rootBounds = root.getBoundingClientRect();
      if (rootBounds.bottom > bounds.top && rootBounds.top < bounds.bottom) {
        // Keep the text above the first card at its scroll offset. A reply
        // farther down the same viewport can move independently of the text.
        return {
          ...place,
          nextId: this.props.state.replies[0]?.id,
          fragment: captureCardFragment(pane, root),
        };
      }
    }
    if (
      pane.scrollTop === 0 &&
      root &&
      !this.props.retainedPlace &&
      !this.props.focusedId &&
      !preserveFirstReply
    )
      return place;
    const first = firstVisibleThreadReply(pane, bounds);
    if (!first) return place;
    const { row, top, shift } = first;
    return {
      ...place,
      id: row.dataset.postId,
      fragment:
        top <= bounds.top ? captureCardFragment(pane, row, shift) : undefined,
      offset: (top - bounds.top) / timelineZoom(pane),
    };
  }
  isReceiptEnd() {
    const pane = this.pane.current;
    return (
      pane &&
      !this.positionedByLink &&
      this.withinReceiptDistance &&
      withinThreadReceiptDistance(pane) &&
      this.isReadingAtEnd()
    );
  }
  isReadingAtEnd() {
    const pane = this.pane.current;
    if (!pane || !isReadingVisible(pane)) return false;
    // The scroll handler will capture the new anchor after checking the end.
    return this.savedPlaceAtOffset(pane)?.atEnd ?? atThreadEnd(pane);
  }
  // Measure only for a signed projection, never on every scroll event.
  // An anchor alone cannot tell whether the new end will clamp scrollTop.
  getProjectionPlace() {
    const place = this.getReadingPlace();
    const pane = this.pane.current;
    if (!place?.id || !pane || !isReadingVisible(pane)) return place;
    const replies = this.props.state.replies;
    const start = replies.findIndex((row) => row.id === place.id);
    if (start < 0) return place;
    if (place.atEnd) return { ...place, visibleCount: replies.length - start };
    const bottom = pane.getBoundingClientRect().bottom;
    const zoom = timelineZoom(pane);
    let low = start;
    let high = replies.length;
    while (low + 1 < high) {
      const index = Math.floor((low + high) / 2);
      const row = pane.querySelector<HTMLElement>(
        `.thread-reply [data-post-id="${CSS.escape(replies[index].id)}"]`,
      );
      if (
        row &&
        row.getBoundingClientRect().top - threadReplyEntranceY(row) * zoom <
          bottom
      )
        low = index;
      else high = index;
    }
    return {
      ...place,
      visibleCount: high - start,
      visibleThrough: replies[low],
    };
  }
  getReadingPlace(): ThreadReadingPlace | null {
    const place = this.currentPlace();
    if (!place) return null;
    // Park only the logical position. Card nodes belong to this mount.
    const { fragment: _fragment, manualGap: _manualGap, ...parked } = place;
    if (
      this.positionOpeningReply &&
      !this.placedUnread &&
      (!this.props.retainedPlace || this.props.newOpeningUnread) &&
      (this.props.waitingForMark || this.props.openingAtUnread)
    )
      parked.pendingUnread = true;
    return parked;
  }
  private get unreadTail() {
    const { firstUnread, focusedId, state } = this.props;
    return this.positionOpeningReply &&
      !focusedId &&
      firstUnread === state.replies.at(-1)?.id
      ? firstUnread
      : undefined;
  }

  private landUnread(pane: HTMLElement, anchor: HTMLElement, offset: number) {
    this.lastCorrection = undefined;
    const id = this.unreadTail;
    const result = restoreTimelineAnchor(pane, anchor, { offset });
    this.clippedUnread =
      result.clamped && id
        ? { id, range: pane.scrollHeight - pane.clientHeight }
        : undefined;
  }

  private restoreAnchoredPlace(
    pane: HTMLElement,
    place: FeedPlace,
    openingAnchor: FeedSnapshot["openingAnchor"],
    followEnd?: boolean,
  ) {
    // A preceding row can grow after verification, even while hidden.
    // The clipped destination belongs to the final unread reply, not the
    // request. Input or a different destination retires it.
    const clipped = this.clippedUnread;
    if (
      clipped &&
      !openingAnchor &&
      clipped.id === this.unreadTail &&
      pane.scrollHeight - pane.clientHeight > clipped.range
    ) {
      const marker = pane.querySelector<HTMLElement>("[data-live-unread]");
      if (marker) {
        this.landUnread(pane, marker, threadUnreadInset(pane, marker));
        return;
      }
    }
    const row = openingAnchor && this.postRow(pane, openingAnchor.id);
    if (openingAnchor && row) {
      const offset = openingAnchor.preview
        ? confirmedReplyOffset(
            pane,
            row,
            openingAnchor.offset,
            openingAnchor.contentInset,
            !this.positionOpeningReply,
          )
        : openingAnchor.offset;
      // The first confirmation is a new destination, like direct placement.
      // Only a reader-selected offset should inherit the preview scroll limit.
      if (openingAnchor.preview && this.positionOpeningReply) {
        this.landUnread(pane, row, offset + threadReplyEntranceY(row));
        return;
      }
      this.restorePlace(pane, {
        ...place,
        id: openingAnchor.id,
        offset,
        fragment: undefined,
      });
      // After the divider commit, remember the ordinary first visible row.
      if (openingAnchor.preview) this.lastCorrection = undefined;
    } else {
      this.restorePlace(pane, place, followEnd);
    }
  }

  private restorePlace(pane: HTMLElement, place: FeedPlace, followEnd = false) {
    if (followEnd) {
      this.lastCorrection = undefined;
      // The receipt tolerance does not grant permission to erase a small
      // manual offset on a refresh with the same scroll range.
      const end = pane.scrollHeight - pane.clientHeight;
      const unchanged =
        this.userNavigated &&
        this.lastViewport?.top === pane.scrollTop &&
        this.lastViewport.maxTop === end;
      if (!unchanged && pane.scrollTop < end)
        setTimelineScrollTop(pane, pane.scrollHeight);
      return;
    }
    const row =
      place.id &&
      pane.querySelector<HTMLElement>(
        `[data-post-id="${CSS.escape(place.id)}"],[data-local-id="${CSS.escape(place.id)}"]`,
      );
    const part = visibleCardPart(pane, place.fragment);
    const anchor = part?.node ?? row;
    if (anchor) {
      this.lastCorrection = restoreTimelineAnchor(pane, anchor, {
        top: place.top,
        offset:
          (part?.offset ?? place.offset ?? 0) + threadReplyEntranceY(anchor),
        keepVisible: !part && place.id === this.openingLink,
      });
      // A reopened thread uses the row offset after its card changed height.
      const offset =
        part && row
          ? part.offset -
            (part.node.getBoundingClientRect().top -
              row.getBoundingClientRect().top) /
              timelineZoom(pane)
          : place.offset;
      this.readingPlace = { ...place, offset, top: this.lastCorrection.top };
      // Keep the intended offset through fractional writes. A physical
      // clamp or a resized viewport establishes a new reading position.
      if (
        this.openingLink &&
        place.id === this.openingLink &&
        (this.lastCorrection.clamped || !this.lastCorrection.remainder)
      )
        this.lastCorrection = undefined;
    } else {
      setTimelineScrollTop(pane, place.top);
      // The root can occupy the entire viewport. Keep its requested offset
      // while a smaller range prevents the browser from applying it.
      this.lastCorrection = {
        top: pane.scrollTop,
        remainder: 0,
        clamped: pane.scrollTop !== place.top,
      };
      const visible = pane.scrollTop === place.top ? this.capturePlace() : null;
      this.readingPlace =
        visible && (visible.id || visible.fragment)
          ? { ...visible, atEnd: place.atEnd }
          : place;
    }
  }

  componentDidUpdate(
    previous: FeedProps,
    _state: unknown,
    snapshot: FeedSnapshot | null,
  ) {
    if (!this.props.paneVisible) this.unreadReveal.cancel();
    if (
      previous.focusedId !== this.props.focusedId ||
      previous.arrivalRequest !== this.props.arrivalRequest
    )
      this.centering.cancel();
    const pane = this.pane.current;
    if (!pane || !snapshot) return;
    const { place, edge, postFocus } = snapshot;
    if (this.props.online) this.lastSavedReply = undefined;
    this.watchContent(pane);
    const { state } = this.props;
    const liveEnd =
      followsThreadResize(place) &&
      previous.state.down.status === "end" &&
      state.down.status === "end";
    const { openingAnchor, followsReply } = snapshot;
    // A live append can precede the older page. Only cancel this frame:
    // keyboard focus can still move before the opening finishes.
    if (followsReply && this.props.focusedId) this.centering.cancel();
    if (
      followsReply ||
      snapshot.receipt ||
      this.props.focusedId ||
      this.props.arrivalRequest !== undefined ||
      this.props.retainedPlace ||
      this.confirmedOnReturn?.id !== this.props.firstUnread
    )
      this.confirmedOnReturn = undefined;
    const visible = isReadingVisible(pane);
    if (!visible && openingAnchor?.preview)
      this.confirmedOnReturn = openingAnchor;
    if (this.savedPreview?.id !== this.props.openingPreview?.postId)
      this.savedPreview = undefined;
    // A direct arrival may bypass beginLink. Retire a pending send even
    // when the link target still needs its page.
    if (this.props.focusedId && this.pendingArrival)
      this.acceptedReply = undefined;
    const placed = this.placeAcceptedReply()
      ? "end"
      : this.placeOpening(pane, false, openingAnchor?.id);
    if (visible) {
      if (!placed)
        this.restoreAnchoredPlace(
          pane,
          place,
          openingAnchor ?? this.confirmedOnReturn,
          liveEnd || followsReply,
        );
      else this.lastCorrection = undefined;
      this.confirmedOnReturn = undefined;
    } else if (targetPlatform === "darwin") {
      // WebKit can suspend layout in a covered window. Apply the saved intent on return.
      if (previous.state.down.status !== "end" || state.down.status !== "end")
        this.followOnReturn = false;
      this.readingPlace = { ...place, atEnd: liveEnd };
    } else if (place.atEnd) {
      // Reflow while hidden keeps the end. A new tail remains below the reader.
      const rows = this.props.messages;
      const previousRows = previous.messages;
      const known = new Set(
        previousRows.flatMap((row) =>
          row.localId ? [row.id, row.localId] : [row.id],
        ),
      );
      const anchor = rows.findIndex(
        (row) => row.id === place.id || (place.id && row.localId === place.id),
      );
      const added = rows
        .slice(anchor + 1)
        .some(
          (row) =>
            !known.has(row.id) && !(row.localId && known.has(row.localId)),
        );
      if (added) this.readingPlace = { ...place, atEnd: false };
    }
    snapshot.revealUnread?.();
    if (
      snapshot.receipt?.restore(
        placed ?? (openingAnchor ? "target" : undefined),
      )
    )
      this.lastCorrection = undefined;
    if (this.clippedUnread && this.clippedUnread.id !== this.unreadTail)
      this.clippedUnread = undefined;
    this.rememberPlace();
    if (followsReply && this.props.focusedId && !this.awaitingContext())
      this.positionOpeningReply = false;
    this.observeUnread();
    if (
      snapshot.focused &&
      (document.activeElement === document.body ||
        document.activeElement === snapshot.focused)
    )
      this.props.restoreLinkFocus?.(pane, snapshot.focused);
    if (document.activeElement === document.body) {
      // A page can remove a focused root or supersede a failed edge.
      if (
        (snapshot.jumpFocused && !this.jumpButton.current) ||
        (snapshot.rootFocused && !pane.querySelector(".thread-root")) ||
        (edge &&
          previous.state[edge].status === "error" &&
          state[edge].status !== "error" &&
          state[edge].status !== "loading")
      )
        pane.focus({ preventScroll: true });
      else if (edge && state[edge].status === "loading")
        // A retry can move into the detached page before it settles.
        pane
          .querySelector<HTMLElement>(`[data-thread-edge="${edge}"]`)
          ?.focus({ preventScroll: true });
      else postFocus?.(pane);
    }
    if (!edge || state[edge].status === "loading") return;
    // A detached page moves the same retry from the trailing boundary
    // inside a day group. Recover focus only if the old button went away.
    const completed = previous.state[edge].status === "loading";
    if (
      state[edge].status === "error" &&
      (completed || document.activeElement === document.body)
    ) {
      pane
        .querySelector<HTMLButtonElement>(`[data-thread-edge="${edge}"] button`)
        ?.focus({ preventScroll: true });
      return;
    }
    if (!completed) return;
    // Restore keyboard focus to the reply next to the old boundary, even when
    // both page reads settle in the same render.
    const old =
      edge === "up" ? previous.state.replies[0] : previous.state.replies.at(-1);
    const oldIndex =
      old && state.replies.findIndex((post) => post.id === old.id);
    const nearest =
      oldIndex !== undefined && oldIndex >= 0
        ? (state.replies[oldIndex + (edge === "up" ? -1 : 1)] ?? old)
        : edge === "up"
          ? state.replies.at(-1)
          : state.replies[0];
    // The opening retry can sit below the saved start even though
    // it checks the upper edge. Keep its actual neighbour when possible.
    const adjacent =
      edge === "up" && previous.olderRetryAfter
        ? pane.querySelector<HTMLElement>(
            `[data-post-id="${previous.olderRetryAfter}"]`,
          )
        : undefined;
    const target =
      adjacent ??
      (nearest &&
        pane.querySelector<HTMLElement>(`[data-post-id="${nearest.id}"]`));
    (target ?? pane).focus({ preventScroll: true });
  }
  render() {
    const { state, online, locale } = this.props;
    const pending = this.state.jump === "loading";
    const lastReplyAt = this.lastReplyAt;
    const inlineSend = this.props.outgoingTail && this.state.jump === "idle";
    const later =
      !isLatestThreadWindow(state, lastReplyAt) &&
      (state.down.status !== "restricted" ||
        lastReplyAt > (state.replies.at(-1)?.createAt ?? 0)) &&
      (online ||
        !this.lastSavedReply ||
        state.replies.at(-1)?.id !== this.lastSavedReply);
    const retryJump = this.state.jump === "failed" && later;
    return (
      <div className="timeline-frame" ref={this.frame}>
        <section
          ref={this.pane}
          onPointerDown={(event) => {
            if (
              startsTimelineDrag(
                event,
                this.centering.pending || this.awaitingContext(),
              )
            )
              this.markUserScroll();
          }}
          {...this.scrollInput.handlers}
          onScroll={() => {
            const pane = this.pane.current;
            if (!pane) return;
            const movement = consumeTimelineScroll(pane, this.lastViewport);
            if (movement === undefined) return;
            if (movement && !this.centering.pending) {
              if (this.holdsOpeningPlace()) {
                this.restoreLayout(undefined, this.readingPlace);
                return;
              }
              this.markUserScroll();
              if (this.props.onEnd && !this.isReadingAtEnd())
                this.props.onEnd(undefined);
              if (this.props.openingPreview === undefined)
                approachThreadEdge(
                  pane,
                  this.props.reader,
                  movement < 0 ? "up" : "down",
                  this.props.canPageRemote && !this.props.waitingForMark,
                );
            }
            if (this.lastViewport?.top !== pane.scrollTop) {
              this.lastCorrection = undefined;
              this.rememberPlace();
            }
            this.observeUnread();
          }}
          data-reading-end={this.props.state.down.status === "end" || undefined}
          // biome-ignore lint/a11y/noNoninteractiveTabindex: Keyboard users can page through this independently scrollable thread.
          tabIndex={0}
          className="timeline-scroll thread-feed"
          {...this.postTouch}
          aria-label={this.props.label}
        >
          <TimelineLayoutScrollOwner value={this.layoutScroll}>
            <span aria-hidden="true" className="timeline-range-marker" />
            {this.props.children}
            <span aria-hidden="true" className="timeline-range-marker" />
          </TimelineLayoutScrollOwner>
        </section>
        {(pending ||
          retryJump ||
          this.props.messages.length > 0 ||
          (later &&
            lastReplyAt > 0 &&
            state.root &&
            state.down.status !== "loading")) &&
          !state.unavailable && (
            <TimelineEndJump
              language={locale}
              mode={online ? "latestReply" : "savedReply"}
              jump={this.jumpToLatest}
              pending={pending}
              onlyAway={(!later && !pending) || inlineSend}
              buttonRef={this.jumpButton}
            />
          )}
        {retryJump && !state.unavailable && (
          <p className="timeline-jump-error" role="alert">
            {copy[locale].latestError}
          </p>
        )}
      </div>
    );
  }
}
