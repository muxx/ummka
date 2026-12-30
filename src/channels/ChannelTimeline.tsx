import {
  Component,
  createRef,
  Fragment,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type {
  LocalChannelWindow,
  LocalPost,
} from "../mattermost/local-history.ts";
import {
  ChannelReadingPosition,
  type ReadingSnapshot,
} from "./channel-reading-position.ts";
import type { TimelineMessage } from "./conversation-rows.ts";
import { articleKey } from "./conversation-rows.ts";
import { HistoryPageEdge, historyPageError } from "./HistoryPageEdge.tsx";
import {
  focusLiveUnread,
  LiveUnreadDivider,
  LiveUnreadStatus,
  TimelineEndJump,
  updateEndJump,
  useLiveUnread,
} from "./LiveUnread.tsx";
import { type LiveUnread, unreadViewportPosition } from "./live-unread.ts";
import {
  HistoricalPrivateMessage,
  usePrivateMessageWindow,
} from "./PrivateSystemMessages.tsx";
import { PaneVisible } from "./pane-visible.ts";
import { PostActionScope } from "./post-action-scope.ts";
import { PostCentering, showPostArrival } from "./post-arrival.ts";
import { ReadingPaneLoading } from "./ReadingPaneLoading.tsx";
import {
  restoreDisclosurePosition,
  type TimelineLayoutScroll,
  TimelineLayoutScrollOwner,
} from "./reading-disclosure.ts";
import { captureTimelineDayFocus, TimelineDays } from "./TimelineDays.tsx";
import {
  type TimelineAuthor,
  TimelinePost,
  useTimelinePostFormat,
} from "./TimelinePost.tsx";
import { timelinePageReach } from "./timeline-paging.ts";
import { createTimelinePostTouch } from "./timeline-post-touch.ts";
import type {
  TimelineDirection,
  TimelineEdgeReads,
} from "./timeline-reader.ts";
import { UnreadReveal } from "./timeline-reveal.ts";
import {
  createTimelineScrollInput,
  startsTimelineDrag,
} from "./timeline-scroll-input.ts";
import { syncTimelineExtent, timelineZoom } from "./timeline-scroll-range.ts";
import {
  appendedMessagePosition,
  captureReceiptPosition,
  focusOutsideTimelinePost,
  measureTimeline,
  measureTimelineFrame,
  observeTimelineContent,
  observeTimelineOffset,
  pendingTimelineMovement,
  restoreTimelineAnchor,
  setTimelineScrollTop,
  type TimelinePlace,
  type TimelineViewport,
  trackTimelineReader,
} from "./timeline-viewport.ts";
import { OwnPublishedPost, retainPostRows } from "./use-own-published-post.ts";
import { workspaceCopy } from "./workspace-copy.ts";
import "./timeline.css";

const copy = {
  en: {
    history: "Channel messages",
    offline: "Offline",
    savedOffline: "Offline · Saved on this device",
    unknownDate: "Unknown date",
    cold: "No history saved on this device yet.",
    empty: "There are no messages in this channel yet.",
    partial: "No messages in this part of the history.",
    limited: "Earlier messages are unavailable on this server.",
    failed: {
      gap: "Couldn’t load messages in this gap",
      older: "Couldn’t load earlier messages",
      newer: "Couldn’t load later messages",
    },
    gap: "History between these messages hasn’t loaded yet.",
    older: "Earlier messages have not been loaded.",
    newer: "Later messages have not been loaded.",
    readOlder: "Show earlier messages",
    readNewer: "Show later messages",
    latestFailed: "Couldn’t load the latest messages.",
  },
  ru: {
    history: "Сообщения канала",
    offline: "Без сети",
    savedOffline: "Без сети · Сохранено на устройстве",
    unknownDate: "Дата неизвестна",
    cold: "На устройстве ещё нет истории этого канала.",
    empty: "В этом канале пока нет сообщений.",
    partial: "В этом участке истории нет сообщений.",
    limited: "Более ранние сообщения недоступны на сервере.",
    failed: {
      gap: "Не удалось загрузить сообщения в пропуске",
      older: "Лента выше не загрузилась",
      newer: "Лента ниже не загрузилась",
    },
    gap: "Лента между этими сообщениями ещё не загружена.",
    older: "Лента выше ещё не загружена.",
    newer: "Лента ниже ещё не загружена.",
    readOlder: "Показать более ранние сообщения",
    readNewer: "Показать более новые сообщения",
    latestFailed: "Последние сообщения не загрузились.",
  },
} as const;
const noEdgeReads: TimelineEdgeReads = {};
const edgeLoading = (edges: TimelineEdgeReads, confirming?: ScrollProps) =>
  Object.keys(edges).some((key) => {
    const read = edges[key];
    if (read?.status !== "loading") return false;
    const gap = confirming?.unreadGap;
    if (!gap) return true;
    if (key === gap) return read.postId !== gap;
    // A leading gap names the first visible post. Its cursor can instead
    // point to the first post outside the saved window.
    const page = confirming.page;
    return (
      key !== "older" ||
      page?.older.kind !== "more" ||
      page.posts.at(-1)?.id !== gap ||
      page.older.postId !== read.postId
    );
  });
export type TimelineProps = {
  initialUnreadId?: string | null;
  initialUnreadGapId?: string | null;
  manualUnreadId?: string | null;
  visible?: boolean;
  viewport?: TimelineViewport;
  channelId: string;
  page: LocalChannelWindow | null;
  locale: keyof typeof copy;
  timeZone?: string;
  offline: boolean;
  inaccessibleBefore?: number;
  author: TimelineAuthor;
  onOpenThread?: (post: LocalPost) => void;
  openThreadPostId?: string;
  threadHidden?: boolean;
  collapsedThreads?: boolean;
  address?: { requestId: number; anchorId: string; threadContext?: boolean };
  restoredPosition?: { requestId: number; place: TimelinePlace };
  edgeReads?: TimelineEdgeReads;
  onPrepareEdge?: (
    direction: TimelineDirection,
    postId: string,
  ) => Promise<(() => void) | undefined> | undefined;
  onReadEdge?: (
    direction: TimelineDirection,
    postId: string,
    intent?: "scroll",
  ) => void;
  messages?: readonly TimelineMessage[];
  ownName?: string;
  localNotice?: ReactNode;
  // null reserves an empty channel while the reply pane announces loading.
  waitingMessage?: string | null;
  unread?: LiveUnread;
  onOpenUnread?: (candidates: readonly string[]) => Promise<boolean>;
  restoreLinkFocus?: (pane: HTMLElement, control: HTMLElement) => boolean;
  onLoadLatest?: (signal: AbortSignal) => Promise<string | null>;
  onLatestError?: (message: string) => void;
  savedNewer?: boolean;
  savedNewerEdge?: boolean;
};

type ScrollProps = {
  paneVisible: boolean;
  restoreLinkFocus?: TimelineProps["restoreLinkFocus"];
  ownsRoute?: () => boolean;
  channelId: string;
  timeZone?: string;
  label: string;
  children: ReactNode;
  viewport?: TimelineViewport;
  historical: boolean;
  page: LocalChannelWindow | null;
  edgeReads: TimelineEdgeReads;
  onPrepareEdge?: TimelineProps["onPrepareEdge"];
  onAutoPage?: TimelineProps["onReadEdge"];
  canReadNewer: boolean;
  messages: readonly TimelineMessage[];
  restoredPosition?: TimelineProps["restoredPosition"];
  unread?: LiveUnread;
  jump?: ReactNode;
  onScrollIntent?: () => void;
  onReaderPlacement?: () => void;
  unreadGap?: string | null;
  onGapPosition: (id: string, position: number | "end") => void;
  unreadMarker?: string | null;
  confirmedUnread?: string | null;
  isOpeningGap: (id: string) => boolean;
};
type ScrollSnapshot = ReadingSnapshot & {
  revealUnread?: () => void;
  gapPosition?: number | "end";
  retainedGapRow?: string;
  receipt?: ReturnType<typeof captureReceiptPosition>;
  focused?: HTMLElement;
  focusAnchor?: { node: HTMLElement; top: number; offset: number };
  postFocus?: ReturnType<typeof captureTimelineDayFocus>;
  edge?: { direction: TimelineDirection; gapId?: string };
};

const readingFocusSelector =
  "article[data-post-id], [data-channel-edge], [data-history-gap]";

class TimelineScroller extends Component<ScrollProps> {
  private readonly unreadReveal = new UnreadReveal();
  private readonly pane = createRef<HTMLElement>();
  getScrollPane() {
    return this.pane.current;
  }
  private lastScrollEdge?: { direction: TimelineDirection; postId: string };

  private focusFrame?: number;

  private observeFocusScroll(pane: HTMLElement) {
    // A native reveal moves the reader without requesting another page.
    if (observeTimelineOffset(pane) && !this.position.isLayoutScroll(pane))
      this.props.onReaderPlacement?.();
  }

  private finishFocusScroll = () => {
    if (this.focusFrame === undefined) return;
    cancelAnimationFrame(this.focusFrame);
    this.focusFrame = undefined;
    if (this.pane.current) this.observeFocusScroll(this.pane.current);
  };

  private readonly scrollInput = createTimelineScrollInput(
    (pane, target, delta) => {
      this.linkedPost = undefined;
      this.centering.cancel();
      this.props.onScrollIntent?.();
      this.finishFocusScroll();
      this.requestNearEdge(pane, delta < 0 ? "older" : "newer", target);
    },
    (pane, input) => this.centering.watchGesture(pane, input),
  );

  private requestNearEdge(
    pane: HTMLElement,
    direction: TimelineDirection,
    inputTarget?: Node,
  ) {
    const reach = timelinePageReach(pane, direction);
    const near = inputTarget ? reach?.atEdge : reach?.remote;
    if (edgeLoading(this.props.edgeReads)) return;
    const duplicate = (side: TimelineDirection, id: string) =>
      !inputTarget &&
      this.lastScrollEdge?.direction === side &&
      this.lastScrollEdge.postId === id;
    const edge = this.props.page?.[direction];
    let postId: string | undefined;
    if (
      near &&
      (direction === "older" || this.props.canReadNewer) &&
      edge?.kind === "more" &&
      !this.props.edgeReads[direction] &&
      !duplicate(direction, edge.postId)
    )
      postId = edge.postId;
    // A visible gap takes the single paging slot before an offscreen edge.
    if ((!postId || !reach?.atEdge) && this.props.page?.gapsBefore?.length) {
      const frame = pane.getBoundingClientRect();
      for (const marker of pane.querySelectorAll<HTMLElement>(
        "[data-history-gap]",
      )) {
        const id = marker.dataset.historyGap;
        if (!id || this.props.edgeReads[id] || duplicate("older", id)) continue;
        const rect = marker.getBoundingClientRect();
        if (rect.height && rect.bottom > frame.top && rect.top < frame.bottom) {
          direction = "older";
          postId = id;
          break;
        }
      }
    }
    if (!postId) {
      if (!inputTarget && !near && !this.props.page?.gapsBefore?.length)
        this.lastScrollEdge = undefined;
      if (
        !inputTarget &&
        !near &&
        edge?.kind === "more" &&
        !this.props.edgeReads[direction] &&
        (direction === "older" || this.props.canReadNewer)
      ) {
        const ready = this.props.onPrepareEdge?.(direction, edge.postId);
        if (ready && reach) {
          const stillHere = trackTimelineReader(pane);
          const page = this.props.page;
          void ready.then((apply) => {
            if (
              apply &&
              this.pane.current === pane &&
              page === this.props.page &&
              stillHere() &&
              !edgeLoading(this.props.edgeReads) &&
              timelinePageReach(pane, direction)
            )
              apply();
          });
        }
      }
      return;
    }
    this.lastScrollEdge = { direction, postId };
    const focusedEdge = document.activeElement?.closest<HTMLElement>(
      this.props.page?.gapsBefore?.includes(postId)
        ? `[data-history-gap="${CSS.escape(postId)}"]`
        : `[data-channel-edge="${direction}"]`,
    );
    if (focusedEdge && pane.contains(focusedEdge))
      focusedEdge.focus({ preventScroll: true });
    this.props.onAutoPage?.(direction, postId, "scroll");
  }
  private readonly postTouch = createTimelinePostTouch(
    true,
    () => this.props.ownsRoute,
  );
  private readonly frame = createRef<HTMLDivElement>();
  private resize?: ResizeObserver;
  private readingInset = 0;
  private insetElement: HTMLElement | null = null;
  private observedContent = new Set<Element>();
  private readonly centering = new PostCentering();
  private clearArrival?: () => void;
  private linkedPost?: string;
  cancelArrival() {
    this.linkedPost = undefined;
    this.centering.cancel();
    this.clearArrival?.();
    this.clearArrival = undefined;
  }
  positionPost(id: string, threadContext = false) {
    this.cancelArrival();
    const pane = this.pane.current,
      row = pane?.querySelector<HTMLElement>(
        `[data-post-id="${CSS.escape(id)}"]`,
      );
    if (!pane || !row) return false;
    if (!threadContext)
      (row.closest<HTMLElement>("article[data-post-id]") ?? row).focus({
        preventScroll: true,
      });
    this.centering.schedule(pane, row, () => {
      // A linked reply keeps focus in the thread. No focus reveal can
      // account for a new channel offset before the scroll event arrives.
      if (threadContext) {
        const movement = pendingTimelineMovement(pane);
        // The frame can precede onScroll. Use the same exact range check
        // when a folded card has clamped the offset to a fractional pixel.
        if (
          movement &&
          !this.centering.isZoomRounding(pane, movement) &&
          !this.position.isLayoutScroll(pane)
        )
          return;
        observeTimelineOffset(pane);
      }
      const frame = this.frame.current;
      if (frame) this.fitPane(pane, measureTimelineFrame(frame));
      this.position.moveTo(pane, row, "center");
      this.linkedPost = id;
      this.rememberReading(pane);
    });
    if (!threadContext) this.clearArrival = showPostArrival(row);
    return true;
  }
  scrollToUnread(id: string, gap: boolean, previousInset?: number) {
    const pane = this.pane.current;
    const row = pane?.querySelector<HTMLElement>(
      `article[data-post-id="${CSS.escape(id)}"]`,
    );
    const olderEdge =
      gap &&
      this.props.page?.posts.at(-1)?.id === id &&
      this.props.page.older.kind !== "end";
    const divider = olderEdge
      ? pane?.querySelector<HTMLElement>('[data-channel-edge="older"]')
      : row?.previousElementSibling;
    if (
      !pane?.clientHeight ||
      !divider ||
      (!olderEdge &&
        !divider.matches(gap ? ".timeline-gap" : "[data-live-unread]"))
    )
      return;
    // The native scrollbar can move before scroll is delivered. Leave
    // the delta for the scroll handler so edge paging still works.
    if (pendingTimelineMovement(pane) && !this.position.isLayoutScroll(pane)) {
      this.props.onScrollIntent?.();
      return;
    }
    // Keep the gap's position if the composer wrapped in the meantime.
    // Leave at least half the viewport for the post after a large resize.
    const inset =
      previousInset === undefined
        ? Math.min(95, pane.clientHeight * 0.17)
        : Math.min(previousInset, pane.clientHeight / 2);
    this.position.moveTo(pane, divider, inset);
    this.position.rememberOpening(pane, this.readingContext(), id);
    return inset;
  }
  focusUnread(id: string, loaded = false) {
    const pane = this.pane.current;
    if (!pane || !focusLiveUnread(pane, id, loaded)) return false;
    this.cancelArrival();
    this.position.resetCorrection();
    this.props.onReaderPlacement?.();
    return true;
  }
  jumpToEnd(moveFocus: boolean, postId = this.props.page?.posts[0]?.id) {
    const pane = this.pane.current;
    if (!pane) return;
    this.cancelArrival();
    this.position.jumpToEnd(pane, this.props.historical);
    this.props.onReaderPlacement?.();
    if (moveFocus) {
      const row =
        postId &&
        pane
          .querySelector<HTMLElement>(`[data-post-id="${CSS.escape(postId)}"]`)
          ?.closest<HTMLElement>("article[data-post-id]");
      (row || pane).focus({ preventScroll: true });
    }
    this.rememberReading(pane);
    this.observeUnread();
  }
  private restoredRequest?: number;
  private hiddenPlace: ReadingSnapshot | undefined = { place: null };
  private readonly position = new ChannelReadingPosition();
  private fittedViewport?: { width: number; height: number };

  private readingContext() {
    return {
      historical: this.props.historical || edgeLoading(this.props.edgeReads),
      viewportChanged: this.viewportChanged(),
      centering: this.centering.pending,
      linkedPost: this.linkedPost,
    };
  }

  private rememberReading(pane: HTMLElement) {
    this.position.remember(pane, this.readingContext());
  }

  private readonly fitBeforePaint = (inset: HTMLElement | null) => {
    this.insetElement = inset;
    const pane = this.pane.current;
    const frame = this.frame.current;
    if (!pane || !frame) return;
    this.fitPane(pane, measureTimelineFrame(frame));
    this.rememberReading(pane);
  };

  private connectViewport(
    viewport: TimelineViewport | undefined,
    pane: HTMLElement | null,
  ) {
    if (!viewport) return;
    viewport.current = pane;
    if ("fitBeforePaint" in viewport)
      viewport.fitBeforePaint = pane ? this.fitBeforePaint : undefined;
  }

  componentDidMount() {
    const pane = this.pane.current;
    this.connectViewport(this.props.viewport, pane);
    const frame = this.frame.current;
    if (!pane || !frame) return;
    const size = measureTimelineFrame(frame);
    this.fitPane(pane, size);
    if (this.restoredRequest === undefined)
      setTimelineScrollTop(pane, pane.scrollHeight);
    else observeTimelineOffset(pane);
    this.rememberReading(pane);
    this.observeUnread();
    this.resize = new ResizeObserver((entries) => {
      if (!this.pane.current) return;
      syncTimelineExtent(pane);
      const view = entries.find((entry) => entry.target === frame);
      if (view) this.fitPane(pane, view.contentRect);
      else if (
        entries.some((entry) => entry.target === document.documentElement)
      )
        this.fitPane(pane, measureTimelineFrame(frame));
      if (entries.some((entry) => this.observedContent.has(entry.target)))
        this.restoreContentLayout(pane);
      this.rememberReading(pane);
      this.observeUnread();
    });
    this.resize.observe(frame);
    this.resize.observe(document.documentElement);
    this.watchContent(pane);
  }

  private watchContent(pane: HTMLElement) {
    const resize = this.resize;
    if (!resize) return;
    // Two cards can change height while the entire row retains its size.
    this.observedContent = observeTimelineContent(
      resize,
      this.observedContent,
      pane,
      ":scope > .timeline-day-group > article, :scope > .timeline-day-group > article [data-published-card]",
    );
  }

  private viewportChanged() {
    return (
      this.fittedViewport?.width !== window.innerWidth ||
      this.fittedViewport.height !== window.innerHeight
    );
  }

  private restoreContentLayout(pane: HTMLElement) {
    const followEnd =
      this.props.page?.newer.kind === "end" &&
      !this.props.historical &&
      !edgeLoading(this.props.edgeReads);
    const reading = this.position.forContentResize(pane, followEnd);
    if (!reading) return false;
    this.restore(pane, reading);
    return true;
  }

  private readonly layoutScroll: TimelineLayoutScroll = {
    disclosureResized: () => {
      // A child layout effect runs before the parent applies a saved return.
      if (this.pendingReturn) return;
      const pane = this.pane.current;
      // Rebase even a truncated correction before the next row notification
      // so its fractional remainder is counted only once.
      if (pane && this.restoreContentLayout(pane)) this.rememberReading(pane);
    },
    disclosure: (place) => {
      const pane = this.pane.current;
      if (place.pane !== pane) return;
      restoreDisclosurePosition(place);
      this.position.rememberDisclosure(pane, this.readingContext());
    },
  };

  private handleReaderMovement(pane: HTMLElement, movement: number) {
    if (!movement) return;
    if (this.focusFrame !== undefined) {
      this.props.onReaderPlacement?.();
      return;
    }
    if (this.centering.pending && this.centering.isZoomRounding(pane, movement))
      return;
    this.linkedPost = undefined;
    this.centering.cancel();
    this.props.onScrollIntent?.();
    this.requestNearEdge(pane, movement < 0 ? "older" : "newer");
  }

  private fitPane(
    pane: HTMLElement,
    { width, height }: Pick<DOMRectReadOnly, "width" | "height">,
  ) {
    if (!width || !height) return;
    const inset = this.insetElement?.offsetHeight ?? 0;
    const inline = `${width}px`;
    const block = `${height}px`;
    if (
      this.readingInset === inset &&
      pane.style.width === inline &&
      pane.style.height === block &&
      !this.viewportChanged()
    )
      return;
    // Sample before an anchor write can mask the drag, then check for
    // nearby pages at the fitted height. The later scroll event sees no delta.
    const movement = observeTimelineOffset(pane);
    const dragged = movement && !this.position.isLayoutScroll(pane);
    if (dragged) this.linkedPost = undefined;
    const reading = this.position.beforeLayout(pane, this.readingContext());
    // A notice above the scrollport changes both its origin and height.
    // Rebase the existing anchor once, alongside the normal resize correction.
    const insetChange = this.fittedViewport ? inset - this.readingInset : 0;
    this.readingInset = inset;
    pane.style.width = inline;
    pane.style.height = block;
    this.fittedViewport = {
      width: window.innerWidth,
      height: window.innerHeight,
    };
    this.restore(pane, { ...reading, insetChange });
    if (dragged) this.handleReaderMovement(pane, movement);
  }

  componentWillUnmount() {
    this.unreadReveal.cancel();
    this.finishFocusScroll();
    this.cancelArrival();
    this.resize?.disconnect();
    this.connectViewport(this.props.viewport, null);
  }

  // Measure the previous DOM immediately before React replaces it.
  getSnapshotBeforeUpdate(previous: ScrollProps): ScrollSnapshot | "hidden" {
    const pane = this.pane.current;
    if (!pane || previous.channelId !== this.props.channelId)
      return { place: null };
    if (!pane.clientHeight) return "hidden";
    const active = document.activeElement;
    const focused =
      active instanceof HTMLElement && pane.contains(active)
        ? active
        : undefined;
    // A fast read can finish while its action still has keyboard focus.
    // Idle actions must keep focus on unrelated timeline updates.
    const boundary =
      focused?.closest<HTMLElement>(
        "[data-channel-edge][data-loading], [data-history-gap][data-loading]",
      ) ?? focused;
    const gapId = boundary?.dataset.historyGap;
    const direction = gapId ? "older" : boundary?.dataset.channelEdge;
    // A native scrollbar drag can precede its scroll event. Do not
    // clamp a partially visible link back into the pane during that gap.
    if (
      this.linkedPost &&
      pendingTimelineMovement(pane) &&
      !this.position.isLayoutScroll(pane)
    )
      this.linkedPost = undefined;
    const navigating = !!this.linkedPost || edgeLoading(this.props.edgeReads);
    const hasNewer = previous.historical || this.props.historical;
    const historical =
      navigating || hasNewer || edgeLoading(previous.edgeReads);
    const append =
      !historical &&
      previous.page?.newer.kind === "end" &&
      this.props.page?.newer.kind === "end"
        ? appendedMessagePosition(pane, previous.messages, this.props.messages)
        : undefined;
    // The visit can outlive a width or font change. Measure the settled
    // gap before React replaces it, unless a live append owns the end.
    let gapPosition: ScrollSnapshot["gapPosition"];
    if (previous.unreadGap && previous.unread === this.props.unread) {
      if (append === "end") gapPosition = "end";
      else if (previous.unreadGap !== this.props.unreadGap) {
        const gap = pane.querySelector(
          `article[data-post-id="${CSS.escape(previous.unreadGap)}"]`,
        )?.previousElementSibling;
        if (gap?.matches(".timeline-gap")) {
          const box = gap.getBoundingClientRect();
          const frame = pane.getBoundingClientRect();
          if (box.height && box.top >= frame.top && box.top < frame.bottom)
            gapPosition = (box.top - frame.top) / timelineZoom(pane);
        }
      }
    }
    // A visible link can receive Tab focus without scrolling. The gap and
    // the confirmed divider can change in two separate React commits.
    let focusAnchor: ScrollSnapshot["focusAnchor"];
    if (
      append !== "end" &&
      focused &&
      !this.pendingReturn &&
      !this.linkedPost &&
      (previous.unreadGap !== this.props.unreadGap ||
        previous.unreadMarker !== this.props.unreadMarker) &&
      focused.closest(readingFocusSelector)
    ) {
      const frame = pane.getBoundingClientRect();
      const box = focused.getBoundingClientRect();
      if (box.height && box.bottom > frame.top && box.top < frame.bottom)
        focusAnchor = {
          node: focused,
          top: pane.scrollTop,
          offset: (box.top - frame.top) / timelineZoom(pane),
        };
    }
    const reading = this.position.beforeLayout(
      pane,
      this.readingContext(),
      historical,
      append,
    );
    // When the gap contained only our posts, the first unread post was
    // already visible. Keep it through both the page and the marker commit.
    const id = previous.unreadGap;
    let { place } = reading;
    let retainedGapRow: string | undefined;
    if (
      id &&
      id === this.props.confirmedUnread &&
      previous.unread === this.props.unread &&
      !this.pendingReturn &&
      !this.linkedPost &&
      !focusAnchor &&
      place
    ) {
      const anchor = place.anchors.find((row) => row.id === id);
      const opening =
        typeof gapPosition === "number" &&
        this.props.isOpeningGap(id) &&
        (!pendingTimelineMovement(pane) || this.position.isLayoutScroll(pane));
      // After a gesture, only retain the reader's own leading anchor.
      if (
        anchor &&
        (anchor === place.anchors[0] ||
          (opening && anchor.offset <= pane.clientHeight / 2))
      ) {
        retainedGapRow = id;
        place = { ...place, anchors: [anchor] };
      }
    }
    return {
      ...reading,
      place,
      // Measure before the gap disappears. The live marker can follow in
      // a second commit before paint, after the post has already moved.
      revealUnread:
        !navigating &&
        // An unread window may still have newer pages on both sides of
        // confirmation. The same gap and visible post identify the visit.
        (!hasNewer || id) &&
        !this.pendingReturn &&
        previous.channelId === this.props.channelId &&
        previous.unread === this.props.unread &&
        !previous.confirmedUnread &&
        this.props.confirmedUnread &&
        // The gap may end at our own post before the first incoming one.
        !edgeLoading(previous.edgeReads, previous)
          ? this.unreadReveal.capture(
              pane,
              this.props.confirmedUnread,
              () => previous.paneVisible && this.props.paneVisible,
            )
          : undefined,
      retainedGapRow,
      gapPosition,
      focusAnchor,
      receipt: !historical
        ? captureReceiptPosition(pane, previous.messages, this.props.messages)
        : undefined,
      // Post actions manage their own focus during local edits and reactions.
      focused:
        previous.page !== this.props.page ||
        edgeLoading(previous.edgeReads) !== edgeLoading(this.props.edgeReads)
          ? focused
          : undefined,
      postFocus: captureTimelineDayFocus(
        focused,
        previous.timeZone !== this.props.timeZone,
      ),
      edge:
        direction === "older" || direction === "newer"
          ? { direction, gapId }
          : undefined,
    };
  }

  componentDidUpdate(
    previous: ScrollProps,
    _state: unknown,
    snapshot: ScrollSnapshot | "hidden",
  ) {
    if (!this.props.paneVisible) this.unreadReveal.cancel();
    const pane = this.pane.current;
    if (previous.channelId !== this.props.channelId) {
      // The pane is reused. A pending native scroll belongs to the old
      // channel and must not suppress the new visit's unread position.
      if (pane) observeTimelineOffset(pane);
      this.position.discardSample();
    }
    if (previous.viewport !== this.props.viewport) {
      this.connectViewport(previous.viewport, null);
      this.connectViewport(this.props.viewport, pane);
    }
    if (!pane) return;
    this.watchContent(pane);
    if (!pane.clientHeight) {
      // The compact frame hides the channel while its thread or navigation is visible.
      if (snapshot !== "hidden") this.hiddenPlace = snapshot;
      return;
    }
    if (
      snapshot !== "hidden" &&
      previous.unreadGap &&
      snapshot.gapPosition !== undefined
    )
      this.props.onGapPosition(previous.unreadGap, snapshot.gapPosition);
    const reading = snapshot === "hidden" ? this.hiddenPlace : snapshot;
    this.hiddenPlace = undefined;
    if (
      snapshot !== "hidden" &&
      snapshot.focusAnchor &&
      snapshot.focusAnchor.node === document.activeElement &&
      pane.contains(snapshot.focusAnchor.node)
    ) {
      restoreTimelineAnchor(
        pane,
        snapshot.focusAnchor.node,
        snapshot.focusAnchor,
      );
      this.position.resetCorrection();
      this.props.onReaderPlacement?.();
    } else if (reading) {
      this.restore(pane, reading);
      if (snapshot !== "hidden" && snapshot.receipt?.restore())
        this.position.resetCorrection();
      if (this.viewportChanged()) this.position.preserveUntilFit(pane, reading);
    }
    if (previous.page !== this.props.page || edgeLoading(previous.edgeReads))
      this.lastScrollEdge = undefined;
    if (snapshot !== "hidden" && document.activeElement === document.body)
      snapshot.postFocus?.(pane);
    if (snapshot !== "hidden" && snapshot.edge)
      this.restoreEdgeFocus(pane, snapshot.edge, previous, snapshot.place);
    else if (
      snapshot !== "hidden" &&
      snapshot.focused &&
      (document.activeElement === document.body ||
        document.activeElement === snapshot.focused) &&
      !this.props.restoreLinkFocus?.(pane, snapshot.focused) &&
      (!snapshot.focused.isConnected || snapshot.focused.matches(":disabled"))
    )
      pane.focus({ preventScroll: true });
    if (snapshot !== "hidden" && snapshot.retainedGapRow) {
      this.props.onReaderPlacement?.();
      this.position.rememberOpening(
        pane,
        this.readingContext(),
        snapshot.retainedGapRow,
      );
    } else this.rememberReading(pane);
    if (snapshot !== "hidden") snapshot.revealUnread?.();
    this.observeUnread();
  }

  private observeUnread = () => {
    const pane = this.pane.current;
    const jump = this.frame.current?.querySelector<HTMLButtonElement>(
      ".timeline-unread-jump",
    );
    if (pane) updateEndJump(pane, jump);
    const { page, unread } = this.props;
    if (!page || !unread) return;
    const position = unreadViewportPosition(pane, "channel");
    if (position !== "inactive")
      unread.observeView(
        page.posts,
        page.newer.kind === "end",
        position === "following",
      );
  };

  private restoreEdgeFocus(
    pane: HTMLElement,
    { direction, gapId }: NonNullable<ScrollSnapshot["edge"]>,
    previous: ScrollProps,
    place: TimelinePlace | null,
  ) {
    const { page, edgeReads } = this.props;
    const key = gapId ?? direction;
    const read = edgeReads[key];
    if (read?.status === "loading") return;
    if (read?.status === "error") {
      pane
        .querySelector<HTMLButtonElement>(
          gapId
            ? `[data-history-gap="${CSS.escape(gapId)}"] button`
            : `[data-channel-edge="${direction}"] button`,
        )
        ?.focus({ preventScroll: true });
      return;
    }
    if (!page) return;
    if (page === previous.page) {
      // A discarded read leaves the original action available. A focused
      // boundary without a surviving button still needs a reading target.
      const active = document.activeElement;
      if (
        !previous.edgeReads[key] ||
        (active instanceof HTMLButtonElement &&
          pane.contains(active) &&
          !active.disabled)
      )
        return;
    }
    const older = direction === "older";
    const boundaryId =
      gapId ??
      (older ? previous.page?.posts.at(-1) : previous.page?.posts[0])?.id;
    const index = page.posts.findIndex((post) => post.id === boundaryId);
    const atEdge =
      !place?.anchors.length ||
      place.anchors.some((row) => row.id === boundaryId);
    const nearest =
      index >= 0 && atEdge ? page.posts[index + (older ? 1 : -1)] : undefined;
    // A cached reprojection can finish a read without advancing its edge.
    // Resume tab navigation at the currently visible post when that happens.
    let target = nearest?.id;
    if (!target) {
      const { anchors } = measureTimeline(pane);
      target =
        (anchors.find((row) => row.offset >= 0) ?? anchors[0])?.id ??
        boundaryId;
    }
    const row = target
      ? pane.querySelector<HTMLElement>(
          `[data-post-id="${CSS.escape(target)}"]`,
        )
      : null;
    (row?.closest<HTMLElement>("article[data-post-id]") ?? pane).focus({
      preventScroll: true,
    });
  }

  private get pendingReturn() {
    const restored = this.props.restoredPosition;
    return restored?.requestId !== this.restoredRequest ? restored : undefined;
  }

  private restore(pane: HTMLElement, reading: ReadingSnapshot) {
    const restored = this.pendingReturn;
    if (restored) {
      this.restoredRequest = restored.requestId;
      this.position.restore(pane, reading, this.linkedPost, restored.place);
    } else this.position.restore(pane, reading, this.linkedPost);
  }

  render() {
    return (
      <div className="timeline-frame" ref={this.frame}>
        <section
          className="timeline-scroll"
          data-channel-id={this.props.channelId}
          {...this.postTouch}
          data-reading-end={this.props.page?.newer.kind === "end" || undefined}
          data-latest={
            (!this.props.historical && this.props.messages.length > 0) ||
            undefined
          }
          // biome-ignore lint/a11y/noNoninteractiveTabindex: This scrollable region is a keyboard target for Page and arrow keys.
          tabIndex={0}
          ref={this.pane}
          onPointerDown={(event) => {
            if (
              !startsTimelineDrag(
                event,
                this.centering.pending || !!this.linkedPost,
              )
            )
              return;
            this.linkedPost = undefined;
            this.centering.cancel();
            this.finishFocusScroll();
          }}
          onFocusCapture={({ target, currentTarget }) => {
            // A modal can take focus before the held finger leaves its original post.
            this.finishFocusScroll();
            if (!currentTarget.contains(target)) {
              this.scrollInput.resetTouch();
              return;
            }
            this.observeFocusScroll(currentTarget);
            // Navigation to an already visible reading control can leave scrollTop unchanged.
            if (target.closest(readingFocusSelector))
              this.props.onReaderPlacement?.();
            if (target !== currentTarget) {
              if (
                this.linkedPost &&
                focusOutsideTimelinePost(currentTarget, target, this.linkedPost)
              )
                this.linkedPost = undefined;
              // WebKit can reveal a newly focused control after focusin.
              this.focusFrame = requestAnimationFrame(this.finishFocusScroll);
            }
          }}
          {...this.scrollInput.handlers}
          onScroll={() => {
            const pane = this.pane.current;
            if (!pane) return;
            const scroll = this.position.readScroll(pane);
            if (!scroll) return;
            this.handleReaderMovement(pane, scroll.movement);
            if (scroll.changed)
              this.position.remember(pane, this.readingContext(), "scroll");
            this.observeUnread();
          }}
          aria-label={this.props.label}
        >
          <TimelineLayoutScrollOwner value={this.layoutScroll}>
            <span
              key={"start-" + this.props.channelId}
              aria-hidden="true"
              className="timeline-range-marker"
            />
            {this.props.children}
            <span
              key={"end-" + this.props.channelId}
              aria-hidden="true"
              className="timeline-range-marker"
            />
          </TimelineLayoutScrollOwner>
        </section>
        {this.props.jump}
      </div>
    );
  }
}

export function ChannelTimeline({
  initialUnreadId,
  initialUnreadGapId,
  manualUnreadId,
  visible = true,
  viewport,
  channelId,
  page,
  locale,
  timeZone,
  offline,
  inaccessibleBefore,
  author,
  onOpenThread,
  openThreadPostId,
  threadHidden = false,
  collapsedThreads,
  address,
  restoredPosition,
  edgeReads = noEdgeReads,
  onPrepareEdge,
  onReadEdge,
  messages,
  ownName,
  localNotice,
  waitingMessage,
  unread,
  onOpenUnread,
  onLoadLatest,
  restoreLinkFocus,
  onLatestError,
  savedNewer,
  savedNewerEdge,
}: TimelineProps) {
  const scroller = useRef<TimelineScroller>(null);
  const jumpButton = useRef<HTMLButtonElement>(null);
  const [jumping, setJumping] = useState(false);
  const [latestLanding, setLatestLanding] = useState<string>();
  const latestJump = useRef<{
    controller: AbortController;
    load: NonNullable<TimelineProps["onLoadLatest"]>;
  }>(undefined);
  const cancelLatestJump = useCallback(() => {
    if (!latestJump.current) return;
    latestJump.current.controller.abort();
    latestJump.current = undefined;
    setJumping(false);
    setLatestLanding(undefined);
  }, []);
  useLayoutEffect(() => {
    if (
      latestJump.current &&
      (!visible || latestJump.current.load !== onLoadLatest)
    )
      cancelLatestJump();
  }, [visible, onLoadLatest, cancelLatestJump]);
  useLayoutEffect(() => () => latestJump.current?.controller.abort(), []);
  const personal = usePrivateMessageWindow(
    { channelId },
    page?.newer.kind === "end" ? scroller : undefined,
  );
  const positioned = useRef<number | null>(null);
  const [unreadLanding, setUnreadLanding] = useState<{
    unread: LiveUnread;
    fresh: ReturnType<LiveUnread["getSnapshot"]>["fresh"];
  }>();
  useEffect(() => {
    if (!address) {
      positioned.current = null;
      scroller.current?.cancelArrival();
      return;
    }
    if (
      positioned.current !== address.requestId &&
      page &&
      (!address.threadContext || visible) &&
      scroller.current?.positionPost(address.anchorId, address.threadContext)
    )
      positioned.current = address.requestId;
  }, [address, page, visible]);
  const text = copy[locale];
  const time = useTimelinePostFormat(locale, timeZone);
  const limited = Boolean(
    inaccessibleBefore || page?.firstInaccessiblePostTime,
  );
  const canReadNewer = !offline || !onLoadLatest || Boolean(savedNewerEdge);
  function readEdge(direction: TimelineDirection, postId: string) {
    cancelLatestJump();
    onReadEdge?.(direction, postId);
  }
  function gapMarker(postId: string) {
    const read = edgeReads[postId];
    const busy = edgeLoading(edgeReads);
    const failed = read?.status === "error";
    return (
      <HistoryPageEdge
        direction="gap"
        gapId={offline ? undefined : postId}
        locale={locale}
        description={
          failed
            ? historyPageError(locale, text.failed.gap, read.reason)
            : text.gap
        }
        failed={failed}
        request={read?.status === "loading" ? read : undefined}
        action={
          failed
            ? {
                label: workspaceCopy[locale].retry,
                disabled: offline,
                busy,
                run: () => readEdge("older", postId),
              }
            : undefined
        }
      />
    );
  }
  function boundary(direction: TimelineDirection) {
    const edge = page?.[direction];
    if (!edge || edge.kind === "end") return null;
    const read =
      edge.kind === "more" && edgeReads[direction]?.postId === edge.postId
        ? edgeReads[direction]
        : undefined;
    const action =
      edge.kind === "more" &&
      onReadEdge &&
      (direction === "older" || canReadNewer)
        ? {
            label: direction === "older" ? text.readOlder : text.readNewer,
            busy: edgeLoading(edgeReads),
            run: () => readEdge(direction, edge.postId),
          }
        : undefined;
    const description =
      read?.status === "error"
        ? historyPageError(locale, text.failed[direction], read.reason)
        : action
          ? undefined
          : text[direction];
    return (
      <HistoryPageEdge
        direction={direction}
        locale={locale}
        description={description}
        request={read?.status === "loading" ? read : undefined}
        failed={read?.status === "error"}
        action={action}
      />
    );
  }
  const ownsRoute = useContext(PostActionScope)?.ownsRoute;
  const paneVisible = useContext(PaneVisible);
  const own = useContext(OwnPublishedPost);
  const feed: readonly TimelineMessage[] =
    messages ?? [...(page?.posts ?? [])].reverse();
  const ordered = own
    ? retainPostRows(feed, own.readings, {
        channelId,
        surface: "channel",
        route: own.route,
      })
    : feed;
  const live = useLiveUnread(unread, ordered);
  const confirmed = initialUnreadGapId ? null : initialUnreadId;
  const first = page?.posts.find((p) => p.id === confirmed);
  useLayoutEffect(() => {
    unread?.positionEntry(first ?? null);
  }, [unread, first]);
  const marker =
    manualUnreadId === undefined
      ? unread
        ? live.marker
        : confirmed
      : manualUnreadId;
  const landedVisit = useRef<{
    channelId: string;
    unread: LiveUnread | undefined;
    gap?: { id: string; inset: number };
  } | null>(null);
  function consumeLanding() {
    // Successful jumps and manual scrolling both override automatic placement.
    landedVisit.current = { channelId, unread };
  }
  useLayoutEffect(() => {
    const target = initialUnreadGapId ?? confirmed;
    if (!visible || !target || manualUnreadId !== undefined) return;
    const previous = landedVisit.current;
    const sameVisit =
      previous?.channelId === channelId && previous.unread === unread;
    const gap = !!initialUnreadGapId;
    // Filling a gap with our own posts can expose another gap before the
    // first unread row. Follow each new gap until confirmation or movement.
    if (
      (!gap && marker !== confirmed) ||
      (sameVisit && (!previous.gap || previous.gap.id === initialUnreadGapId))
    )
      return;
    const inset = scroller.current?.scrollToUnread(
      target,
      gap,
      sameVisit ? previous.gap?.inset : undefined,
    );
    if (inset !== undefined)
      landedVisit.current = {
        channelId,
        unread,
        gap: gap ? { id: target, inset } : undefined,
      };
  }, [
    channelId,
    confirmed,
    initialUnreadGapId,
    manualUnreadId,
    marker,
    unread,
    visible,
  ]);
  useLayoutEffect(() => {
    if (!unreadLanding) return;
    const first = ordered.find(
      (row) => !row.outgoing && unreadLanding.fresh.has(row.id),
    );
    if (
      unreadLanding.unread === unread &&
      first &&
      scroller.current?.focusUnread(first.id, true)
    )
      unread.dismissJump(unreadLanding.fresh);
    setUnreadLanding(undefined);
  }, [ordered, unread, unreadLanding]);

  useLayoutEffect(() => {
    if (!latestLanding || !latestJump.current) return;
    if (page?.posts.some(({ id }) => id === latestLanding))
      scroller.current?.jumpToEnd(
        document.activeElement === jumpButton.current,
        latestLanding,
      );
    latestJump.current = undefined;
    setJumping(false);
    setLatestLanding(undefined);
  }, [latestLanding, page]);

  const atLatest = page?.newer.kind === "end";
  const hasLater = !atLatest && (!offline || savedNewer);
  const fresh = Boolean(live.first) && !jumping;
  const showEndJump =
    visible && (fresh || jumping || (onLoadLatest && page?.posts.length));
  async function jumpToLatest() {
    if (!address && (atLatest || (offline && !savedNewer))) {
      scroller.current?.jumpToEnd(
        document.activeElement === jumpButton.current,
      );
      return;
    }
    if (!onLoadLatest || latestJump.current) return;
    const controller = new AbortController();
    latestJump.current = { controller, load: onLoadLatest };
    setJumping(true);
    const id = await onLoadLatest(controller.signal);
    if (controller.signal.aborted) return;
    if (id) setLatestLanding(id);
    else {
      latestJump.current = undefined;
      setJumping(false);
      onLatestError?.(text.latestFailed);
    }
  }
  async function jumpToUnread() {
    if (!unread) return;
    const { fresh } = unread.getSnapshot();
    if (!fresh.size) return;
    const mounted = ordered.filter((row) => !row.outgoing && fresh.has(row.id));
    const first = mounted[0];
    // When every older or same-time candidate is mounted, its DOM order
    // already reflects the committed timeline.
    const mountedIds = new Set(mounted.map(({ id }) => id));
    const missingEarlier =
      first &&
      [...fresh].some(
        ([id, stamp]) =>
          stamp.createAt <= first.createAt && !mountedIds.has(id),
      );
    if (first && !missingEarlier && scroller.current?.focusUnread(first.id))
      unread.dismissJump(fresh);
    else if (await onOpenUnread?.([...fresh.keys()]))
      setUnreadLanding({ unread, fresh });
  }
  const empty =
    page?.older.kind === "end" && page.newer.kind === "end" && !limited;
  return (
    <div
      className="channel-timeline"
      data-surface="message"
      data-hour12={time.clock.resolvedOptions().hour12 || undefined}
    >
      {offline && (
        <div className="timeline-status" role="status">
          {page ? text.savedOffline : text.offline}
        </div>
      )}
      <TimelineScroller
        paneVisible={paneVisible}
        restoreLinkFocus={restoreLinkFocus}
        ownsRoute={ownsRoute}
        ref={scroller}
        channelId={channelId}
        timeZone={time.timeZone}
        label={text.history}
        viewport={viewport}
        restoredPosition={restoredPosition}
        page={page}
        edgeReads={edgeReads}
        onPrepareEdge={onPrepareEdge}
        onAutoPage={onReadEdge}
        canReadNewer={canReadNewer}
        unreadGap={initialUnreadGapId}
        confirmedUnread={manualUnreadId === undefined ? confirmed : null}
        isOpeningGap={(id) => landedVisit.current?.gap?.id === id}
        onGapPosition={(id, position) => {
          const visit = landedVisit.current;
          if (
            visit?.channelId !== channelId ||
            visit.unread !== unread ||
            visit.gap?.id !== id
          )
            return;
          if (position === "end") consumeLanding();
          else visit.gap.inset = position;
        }}
        unreadMarker={
          manualUnreadId === undefined && marker === confirmed
            ? confirmed
            : null
        }
        onReaderPlacement={consumeLanding}
        onScrollIntent={() => {
          consumeLanding();
          cancelLatestJump();
        }}
        messages={ordered}
        historical={!!page && page.newer.kind !== "end"}
        unread={unread}
        jump={
          <>
            <LiveUnreadStatus language={locale} count={live.count} />
            {showEndJump ? (
              <TimelineEndJump
                language={locale}
                mode={
                  fresh ? "jump" : offline && !atLatest ? "saved" : "latest"
                }
                pending={jumping}
                onlyAway={!fresh && !jumping && !hasLater}
                buttonRef={jumpButton}
                jump={fresh ? jumpToUnread : jumpToLatest}
              />
            ) : null}
          </>
        }
      >
        {limited && <div className="timeline-limit">{text.limited}</div>}
        {boundary("older")}
        {localNotice}
        <TimelineDays
          notices={personal.feed}
          messages={ordered}
          separateEvents={new Set([address?.anchorId, openThreadPostId])}
          groupStarts={new Set([marker, ...(page?.gapsBefore ?? [])])}
          eventJumpId={live.first}
          locale={locale}
          timeZone={timeZone}
          author={author}
          unknownDate={text.unknownDate}
        >
          {(row, hasContinuation) => (
            <Fragment key={articleKey(row.post)}>
              {page?.gapsBefore?.includes(row.post.id) &&
                gapMarker(row.post.id)}
              {row.post.id === marker && (
                <LiveUnreadDivider language={locale} />
              )}
              <TimelinePost
                {...row}
                hasContinuation={hasContinuation}
                addressed={
                  !address?.threadContext && address?.anchorId === row.post.id
                }
                focusable
                locale={locale}
                author={author}
                time={time.clock}
                titleDate={time.titleDate}
                menuDate={time}
                ownName={ownName}
                onOpenThread={onOpenThread}
                expanded={!threadHidden && openThreadPostId === row.post.id}
                parkedThread={threadHidden && openThreadPostId === row.post.id}
                collapsedThreads={collapsedThreads}
              />
            </Fragment>
          )}
        </TimelineDays>
        {!ordered.length &&
          waitingMessage !== null &&
          (waitingMessage !== undefined ? (
            <ReadingPaneLoading message={waitingMessage} />
          ) : (
            (page || !limited) && (
              <p className="timeline-empty">
                {!page ? text.cold : empty ? text.empty : text.partial}
              </p>
            )
          ))}
        {boundary("newer")}
      </TimelineScroller>
      <HistoricalPrivateMessage
        notices={personal.nearby}
        locale={locale}
        timeZone={timeZone}
      />
    </div>
  );
}
