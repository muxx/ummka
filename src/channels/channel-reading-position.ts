import {
  captureCardFragment,
  type ReadingFragment,
  visibleCardPart,
} from "./timeline-card-fragment.ts";
import { clampedTimelineOffset } from "./timeline-scroll-range.ts";
import {
  isReadingVisible,
  isTimelineAtEnd,
  isTimelineLayoutScroll,
  isTimelineRangeClamp,
  isTimelineScrollPosition,
  isTimelineZoomSnap,
  measureTimeline,
  observeTimelineOffset,
  positionTimelineTarget,
  recordTimelineScroll,
  restoreTimelineAnchor,
  setTimelineScrollTop,
  type TimelinePlace,
  type TimelineScrollCorrection,
} from "./timeline-viewport.ts";

export type ReadingSnapshot = {
  place: TimelinePlace | null;
  fragment?: ReadingFragment;
  insetChange?: number;
};

type ReadingContext = {
  historical: boolean;
  viewportChanged: boolean;
  centering: boolean;
  linkedPost?: string;
};

// One sample spans React commits, native scroll events and ResizeObserver.
// A layout correction may run before the browser delivers a reader's scroll.
export class ChannelReadingPosition {
  private lastCorrection?: TimelineScrollCorrection;
  private followedEndAt?: number;
  private saved?: ReadingSnapshot &
    ReturnType<typeof recordTimelineScroll> & {
      manual?: boolean;
      opening?: boolean;
    };

  discardSample() {
    this.saved = undefined;
  }

  preserveUntilFit(pane: HTMLElement, reading: ReadingSnapshot) {
    this.saved = { ...reading, ...recordTimelineScroll(pane) };
  }

  isLayoutScroll(pane: HTMLElement) {
    return isTimelineLayoutScroll(pane, this.saved);
  }

  private updateRange(pane: HTMLElement) {
    const saved = this.saved;
    if (saved)
      Object.assign(
        saved,
        recordTimelineScroll(pane, saved.withinFollowDistance),
      );
  }

  readScroll(pane: HTMLElement) {
    const top = pane.scrollTop;
    const movement = observeTimelineOffset(pane);
    if (this.isLayoutScroll(pane)) {
      this.updateRange(pane);
      return;
    }
    // A prior layout pass may already have sampled the reader's new offset.
    return { movement, changed: this.saved?.top !== top || movement !== 0 };
  }

  resetCorrection() {
    this.lastCorrection = undefined;
    this.followedEndAt = undefined;
  }

  moveTo(pane: HTMLElement, target: Element, position: "center" | number) {
    if (position === "center") this.lastCorrection = undefined;
    positionTimelineTarget(pane, target, position);
    this.followedEndAt = undefined;
  }

  jumpToEnd(pane: HTMLElement, historical: boolean) {
    this.lastCorrection = undefined;
    setTimelineScrollTop(pane, pane.scrollHeight);
    this.followedEndAt = historical ? undefined : pane.scrollTop;
  }

  rememberOpening(pane: HTMLElement, context: ReadingContext, unread: string) {
    // The partially visible row above the divider can rewrap on first layout.
    // Prefer the unread row for this sample without turning it into a link.
    this.resetCorrection();
    this.saved = {
      ...this.measureReading(
        pane,
        context.historical,
        context.linkedPost,
        unread,
      ),
      opening: true,
    };
  }

  rememberDisclosure(pane: HTMLElement, context: ReadingContext) {
    this.resetCorrection();
    // The requested message becomes the reading position even when scrollTop stays put.
    this.saved = this.measureReading(
      pane,
      context.historical,
      context.linkedPost,
    );
  }

  forContentResize(pane: HTMLElement, followEnd: boolean) {
    const saved = this.saved;
    if (!saved || !pane.clientHeight || !isTimelineScrollPosition(pane, saved))
      return;
    // The true end can advance a fraction even if CSSOM reports the same height.
    if (saved.place ? saved.place.anchors.length : followEnd) return saved;
  }

  private readingFragment(pane: HTMLElement, place: TimelinePlace | null) {
    const first = place?.anchors[0];
    if (!first?.published || first.offset > 0) return;
    const row = pane.querySelector<HTMLElement>(
      `[data-post-id="${CSS.escape(first.id)}"]`,
    );
    if (!row) return;
    return captureCardFragment(pane, row);
  }

  private measureReading(
    pane: HTMLElement,
    historical: boolean,
    linkedPost?: string,
    unread?: string,
  ) {
    const place = this.place(
      pane,
      !historical && !linkedPost,
      linkedPost ?? unread,
    );
    return {
      ...recordTimelineScroll(pane),
      place,
      fragment: this.readingFragment(pane, place),
    };
  }

  remember(
    pane: HTMLElement,
    context: ReadingContext,
    source: "layout" | "scroll" = "layout",
  ) {
    if (!pane.clientHeight || context.viewportChanged) return;
    // Returning to a previously clamped offset after a gesture is a new position.
    if (this.lastCorrection?.top !== pane.scrollTop)
      this.lastCorrection = undefined;
    if (this.lastCorrection?.clamped && this.saved?.place) {
      this.updateRange(pane);
      return;
    }
    // Focus can reveal the link before its placement frame. Reader input
    // cancels centering and owns the position from then on.
    const manual =
      !context.centering && this.holdManualPosition(pane, source === "scroll");
    this.saved = manual
      ? { ...this.measureReading(pane, true, context.linkedPost), manual: true }
      : this.measureReading(pane, context.historical, context.linkedPost);
  }

  private holdManualPosition(pane: HTMLElement, scrolled: boolean) {
    const previous = this.saved;
    // ResizeObserver can see the gesture before scroll. Two offsets can
    // round to the same CSSOM maximum. Only a true range clamp is automatic.
    if (!scrolled) {
      if (
        previous?.top === pane.scrollTop ||
        (previous && isTimelineZoomSnap(pane, previous)) ||
        this.lastCorrection?.top === pane.scrollTop
      )
        return previous?.manual;
      if (!previous || isTimelineRangeClamp(pane, previous)) return false;
    }
    // Remember the gesture even far from the end. Shrinking content
    // can later put this same position inside the rounding tolerance.
    return (
      !isTimelineAtEnd(pane) ||
      pane.scrollTop <
        (clampedTimelineOffset(pane, pane.scrollHeight) ??
          pane.scrollHeight - pane.clientHeight)
    );
  }

  beforeLayout(
    pane: HTMLElement,
    context: ReadingContext,
    historical = context.historical,
    append?: "anchor" | "end",
  ): ReadingSnapshot {
    if (append === "end") return { place: null };
    if (append === "anchor") {
      const saved = this.saved;
      return saved?.place && isTimelineScrollPosition(pane, saved)
        ? saved
        : this.measureReading(pane, true, context.linkedPost);
    }
    // React can commit between a gesture and its scroll event. Use the same
    // sampling as ResizeObserver before restoring the pre-commit anchor.
    if (
      this.saved &&
      isReadingVisible(pane) &&
      !isTimelineScrollPosition(pane, this.saved)
    )
      this.remember(pane, context);
    const saved = this.saved;
    // A row can grow before React appends a post and before ResizeObserver
    // sees the growth. Keep the link or live end unless the reader moved.
    if (saved && isTimelineScrollPosition(pane, saved)) {
      // WebKit can hide the window between filling a gap and inserting
      // the divider. The opening row still owns this unchanged offset.
      if (saved.opening && saved.place && !context.centering) return saved;
      if (
        isReadingVisible(pane) &&
        ((saved.manual && !context.centering) ||
          (context.linkedPost &&
            saved.place?.anchors[0]?.id === context.linkedPost) ||
          (!historical && saved.place === null))
      )
        return saved;
    }
    // Responsive rows can already have reflowed at the old pane width.
    if (saved && (context.viewportChanged || this.lastCorrection?.clamped)) {
      const limit = Math.max(0, pane.scrollHeight - pane.clientHeight);
      if (
        (!historical || saved.place) &&
        (pane.scrollTop === saved.top ||
          pane.scrollTop === Math.min(saved.top, limit))
      )
        return saved;
    }
    return this.measureReading(pane, historical, context.linkedPost);
  }

  private place(pane: HTMLElement, followEnd: boolean, preferred?: string) {
    const place = measureTimeline(pane, followEnd);
    // Content can grow before React's next update while the scrollTop stays
    // where the reader last followed the end.
    if (
      followEnd &&
      (place.atBottom ||
        (isReadingVisible(pane) &&
          this.followedEndAt !== undefined &&
          Math.abs(place.top - this.followedEndAt) <= 2))
    )
      return null;
    this.followedEndAt = undefined;
    if (preferred) {
      const index = place.anchors.findIndex(
        (anchor) => anchor.id === preferred,
      );
      if (index > 0) place.anchors.unshift(...place.anchors.splice(index, 1));
    }
    return place;
  }

  restore(
    pane: HTMLElement,
    snapshot: ReadingSnapshot,
    linkedPost?: string,
    returnTo?: TimelinePlace,
  ) {
    const place = returnTo ?? snapshot.place;
    const fragment = returnTo ? undefined : snapshot.fragment;
    const correction = this.lastCorrection;
    this.lastCorrection = undefined;
    if (!place || (place.atBottom && !place.anchors.length)) {
      setTimelineScrollTop(pane, pane.scrollHeight);
      if (returnTo || this.followedEndAt !== undefined)
        this.followedEndAt = pane.scrollTop;
      return;
    }
    this.followedEndAt = undefined;
    const reading = findReadingAnchor(pane, place, fragment);
    if (reading) {
      this.lastCorrection = restoreTimelineAnchor(
        pane,
        reading.node,
        {
          top: place.top,
          offset: reading.offset - (returnTo ? 0 : (snapshot.insetChange ?? 0)),
          keepVisible:
            !!linkedPost && reading.node.dataset.postId === linkedPost,
        },
        correction,
      );
    } else setTimelineScrollTop(pane, place.top);
  }
}

function findReadingAnchor(
  pane: HTMLElement,
  place: TimelinePlace,
  fragment?: ReadingFragment,
) {
  let originalRow: ReadingFragment["parts"][number] | undefined;
  for (const anchor of place.anchors) {
    const row = pane.querySelector<HTMLElement>(
      `[data-post-id="${CSS.escape(anchor.id)}"],[data-local-id="${CSS.escape(anchor.id)}"]`,
    );
    if (!row) continue;
    if (fragment?.row !== row) return { node: row, offset: anchor.offset };
    const part = visibleCardPart(pane, fragment);
    if (part) return part;
    // When the visible fragment is gone, preserve the next visible post.
    originalRow = { node: row, offset: anchor.offset };
  }
  return originalRow;
}
