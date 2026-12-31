import type { RefObject } from "react";
import { isAndroid, isMobile } from "../build-platform.ts";
import {
  clampedTimelineOffset,
  hasRetainedOverflow,
  syncTimelineExtent,
  timelineZoom,
} from "./timeline-scroll-range.ts";

export type TimelineViewport = RefObject<HTMLElement | null> & {
  fitBeforePaint?: (inset: HTMLElement | null) => void;
};
// Store offsets in the same local CSS pixels as scrollTop. The scale of
// the bounding rectangles can change between capture and restoration.
type Anchor = { id: string; offset: number; published: boolean };

// A browser scroll event does not distinguish an app-requested jump from a
// native scroll. Record the applied (possibly clamped) offset at each write.
// App writes and range clamps keep the same record. Replace it on reader
// movement, even when a layout pass samples it before the scroll event.
const scrollOffsets = new WeakMap<
  HTMLElement,
  ReturnType<typeof timelineRange> & {
    zoom: number;
    readerTop: number;
    movement: number;
  }
>();

// Sample without consuming the reader's direction. A tap or editor correction
// can run before the frame and scroll handlers that use it for paging.
function scrollRecord(pane: HTMLElement) {
  const top = pane.scrollTop;
  const previous = scrollOffsets.get(pane);
  const zoom = timelineZoom(pane);
  let movement = 0;
  if (previous) {
    if (previous.top === top && previous.zoom === zoom) return previous;
    // The true end can exceed the rounded CSSOM range. A one-pixel
    // movement at a fixed scale is automatic only on an actual clamp.
    if (previous.top === top || isTimelineLayoutScroll(pane, previous)) {
      Object.assign(previous, timelineRange(pane, top), { zoom });
      return previous;
    }
    // During a drag, an intervening app write can be on the other side
    // of the pointer. Compare consecutive reader positions until delivery.
    const from = previous.movement ? previous.readerTop : previous.top;
    movement = top - from || previous.movement;
  }
  const record = {
    ...timelineRange(pane, top),
    zoom,
    readerTop: top,
    movement,
  };
  scrollOffsets.set(pane, record);
  return record;
}

export function trackTimelineReader(pane: HTMLElement) {
  const opening = scrollRecord(pane);
  Object.assign(opening, timelineRange(pane, opening.top));
  return () =>
    scrollOffsets.get(pane) === opening && scrollRecord(pane) === opening;
}

function timelineExtent(pane: HTMLElement) {
  // The two range markers move together on scroll. Their separation
  // retains the subpixel range lost when scrollHeight is rounded.
  const first = pane.firstElementChild?.getBoundingClientRect().top ?? 0;
  const last = pane.lastElementChild?.getBoundingClientRect().top ?? 0;
  return last - first - pane.getBoundingClientRect().height;
}

export function timelinePixelScale(pane: HTMLElement) {
  return (
    (pane.ownerDocument.defaultView?.devicePixelRatio ?? 1) * timelineZoom(pane)
  );
}

// The two integer CSSOM heights may differ from their exact difference by
// one CSS pixel. Clamping can additionally quantize to a device pixel.
export function scrollRangeRounding(pane: HTMLElement) {
  return 1 + 1 / timelinePixelScale(pane);
}

// Chromium can snap to a layout pixel before dividing out CSS zoom.
// Widen only the band for probing, never the final movement threshold.
function rangeProbeTolerance(pane: HTMLElement) {
  return scrollRangeRounding(pane) + 1 / timelineZoom(pane);
}

// SQLite projection and the rendered list use the same pre-layout reading position.
const observedScroll = new WeakMap<
  HTMLElement,
  ReturnType<typeof recordTimelineScroll>
>();

// Reader input can arrive at the new scale before resize or scroll.
const inputZoom = new WeakMap<HTMLElement, number>();

export function beginTimelineInput(pane: HTMLElement) {
  inputZoom.set(pane, timelineZoom(pane));
}

function timelineRange(pane: HTMLElement, top: number) {
  const maxTop = Math.max(0, pane.scrollHeight - pane.clientHeight);
  return {
    top,
    maxTop,
    extent:
      top >= maxTop - rangeProbeTolerance(pane)
        ? timelineExtent(pane)
        : undefined,
  };
}

export function recordTimelineScroll(
  pane: HTMLElement,
  withinFollowDistance = isWithinFollowDistance(pane),
) {
  const top = pane.scrollTop;
  const sample = {
    ...timelineRange(pane, top),
    zoom: timelineZoom(pane),
    withinFollowDistance,
  };
  const offset = scrollOffsets.get(pane);
  if (offset?.top === top) {
    offset.zoom = sample.zoom;
    offset.maxTop = sample.maxTop;
    offset.extent = sample.extent;
  }
  inputZoom.delete(pane);
  observedScroll.set(pane, sample);
  return sample;
}

// WebKit can deliver a fractional scroll offset before notifying ResizeObserver.
// Only a smaller scroll range can clamp an offset that the reader already chose.
export function isTimelineRangeClamp(
  pane: HTMLElement,
  previous?: ReturnType<typeof timelineRange>,
) {
  if (!previous) return false;
  const top = pane.scrollTop;
  if (top >= previous.top) return false;
  const maxTop = Math.max(0, pane.scrollHeight - pane.clientHeight);
  const rounding = rangeProbeTolerance(pane);
  if (
    previous.top < maxTop - rounding ||
    Math.abs(top - Math.min(previous.top, maxTop)) > rounding
  )
    return false;
  const shrank =
    maxTop < previous.maxTop ||
    (maxTop === previous.maxTop &&
      previous.extent !== undefined &&
      timelineExtent(pane) < previous.extent);
  return (
    shrank && clampedTimelineOffset(pane, previous.top, "scrollable") === top
  );
}

// A CSS zoom change can round the same scroll offset to a different
// pixel. At a fixed scale even the smallest change belongs to the reader.
export function isTimelineZoomSnap(
  pane: HTMLElement,
  previous: { top: number; zoom: number },
  top = pane.scrollTop,
  zoom = timelineZoom(pane),
) {
  return (
    previous.zoom !== zoom &&
    inputZoom.get(pane) !== zoom &&
    Math.abs(previous.top - top) <= 1
  );
}

export function isTimelineLayoutScroll(
  pane: HTMLElement,
  previous?: ReturnType<typeof timelineRange> & { zoom: number },
) {
  return (
    !!previous &&
    previous.top !== pane.scrollTop &&
    (isTimelineZoomSnap(pane, previous) || isTimelineRangeClamp(pane, previous))
  );
}

export function isTimelineScrollPosition(
  pane: HTMLElement,
  previous: ReturnType<typeof recordTimelineScroll>,
) {
  return (
    pane.scrollTop === previous.top || isTimelineLayoutScroll(pane, previous)
  );
}

// ResizeObserver reports layout dimensions. A synchronous read includes
// CSS zoom, which applying those dimensions as inline styles would repeat.
export function measureTimelineFrame(frame: HTMLElement) {
  const { width, height } = frame.getBoundingClientRect();
  const zoom = timelineZoom(frame);
  return { width: width / zoom, height: height / zoom };
}

export function observeTimelineContent(
  resize: ResizeObserver,
  prior: Set<Element>,
  pane: HTMLElement,
  rows: string,
) {
  syncTimelineExtent(pane);
  const next = new Set([...pane.children, ...pane.querySelectorAll(rows)]);
  for (const element of prior)
    if (!next.has(element)) resize.unobserve(element);
  for (const element of next) if (!prior.has(element)) resize.observe(element);
  return next;
}

// A mixed-axis wheel may scroll the feed, a nested block, or both.
// Match the vertical displacement the available range actually permits.
export function matchesTimelineWheel(
  pane: HTMLElement,
  start: number,
  delta: number,
) {
  const end = Math.max(0, pane.scrollHeight - pane.clientHeight);
  // Wheel pixels use viewport coordinates. scrollTop uses the pane's
  // local coordinates, including when CSS zoom scales the workspace.
  const localDelta = delta / timelineZoom(pane);
  const target = Math.min(end, Math.max(0, start + localDelta));
  return (
    (pane.scrollTop - start) * delta > 0 &&
    Math.abs(pane.scrollTop - target) <= scrollRangeRounding(pane)
  );
}

// Layout may see a reader offset before the browser delivers scroll.
// Leave the direction for the handler that decides whether to page.
export function pendingTimelineMovement(pane: HTMLElement) {
  return scrollRecord(pane).movement;
}

export function observeTimelineOffset(pane: HTMLElement) {
  const record = scrollRecord(pane);
  const movement = record.movement;
  record.movement = 0;
  return movement;
}

// Update only the geometry. A smaller range can bring a reader close to
// the end without giving new messages permission to follow it.
export function updateTimelineRange(
  pane: HTMLElement,
  sample: ReturnType<typeof recordTimelineScroll>,
) {
  Object.assign(
    sample,
    recordTimelineScroll(pane, sample.withinFollowDistance),
  );
}

// Consume a delivered scroll once. Layout changes rebase the sample in place
// and skip reader handling. Zero still lets the caller observe an app write.
export function consumeTimelineScroll(
  pane: HTMLElement,
  sample?: ReturnType<typeof recordTimelineScroll>,
) {
  const movement = observeTimelineOffset(pane);
  if (sample && isTimelineLayoutScroll(pane, sample)) {
    updateTimelineRange(pane, sample);
    return;
  }
  return movement;
}

export function setTimelineScrollTop(pane: HTMLElement, top: number) {
  const record = scrollRecord(pane);
  // Writing the current offset can clamp a native WebKit rubber-band gesture.
  if (record.top !== top) pane.scrollTop = top;
  Object.assign(record, timelineRange(pane, pane.scrollTop));
}

// Only the linked article (including its controls) receives automatic focus.
// Let the browser reveal other posts and history controls during paging.
export function focusOutsideTimelinePost(
  pane: HTMLElement,
  focus: Element | null,
  id: string,
) {
  if (!focus || focus === pane || !pane.contains(focus)) return null;
  return focus.closest<HTMLElement>("[data-post-id]")?.dataset.postId === id
    ? null
    : focus;
}

export function dateInset(row: Element, height: number) {
  const day = row
    .closest(".timeline-day-group")
    ?.querySelector(":scope > .timeline-day");
  return Math.min(day?.getBoundingClientRect().height ?? 0, height / 2);
}

// DOM rectangles include CSS zoom. scrollTop, the requested inset and
// the temporary entrance translation are all in layout pixels.
export function positionTimelineTarget(
  pane: HTMLElement,
  target: Element,
  position: "center" | number,
  entranceY = 0,
) {
  // WebKit can still be applying the previous zoom to the scroll offset.
  // Read it before measuring the target so both belong to the same layout.
  const current = pane.scrollTop;
  const viewport = pane.getBoundingClientRect();
  const bounds = target.getBoundingClientRect();
  const zoom = timelineZoom(pane);
  const inset =
    position === "center"
      ? Math.max(
          dateInset(target, viewport.height),
          (viewport.height - bounds.height) / 2,
        ) / zoom
      : position;
  setTimelineScrollTop(
    pane,
    current + (bounds.top - viewport.top) / zoom - inset - entranceY,
  );
}

// Read the first published line below the heading, even when a pin
// changes position as adjacent posts separate.
export function leadingTimelineContent(row: HTMLElement) {
  const body = row.querySelector(":scope > .timeline-post-body");
  return (
    body?.querySelector(".post-body-disclosure .published-post") ??
    body?.querySelector(":scope > :not(header):not(.timeline-pin)")
  );
}

export function isReadingVisible(pane: HTMLElement) {
  return pane.ownerDocument.visibilityState === "visible";
}

export function isTimelineAtEnd(pane: HTMLElement) {
  return pane.scrollHeight - pane.clientHeight - pane.scrollTop <= 2;
}

// A gesture uses the range the reader could actually scroll, including
// retained overflow if React has not committed the second card yet.
export function hasManualTimelineGap(pane: HTMLElement) {
  return (
    !isTimelineAtEnd(pane) ||
    pane.scrollTop <
      (clampedTimelineOffset(pane, pane.scrollHeight, "scrollable") ??
        pane.scrollHeight - pane.clientHeight)
  );
}

// Only new arrivals use the wider gap. Keep it in the same CSS pixels as
// the message rows, independent of screen density and WebView zoom.
export function isWithinFollowDistance(pane: HTMLElement) {
  return withinEndDistance(pane, 40);
}

// Preserve the receipt guard independently of auto-follow. At high zoom
// the native Android limit can be narrower than the 8px thread end check.
export function withinThreadReceiptDistance(pane: HTMLElement) {
  if (isAndroid) return withinEndDistance(pane, 60, timelinePixelScale(pane));
  return withinEndDistance(pane, isMobile ? 60 / timelineZoom(pane) : 10);
}

export function withinEndDistance(
  pane: HTMLElement,
  threshold: number,
  physicalScale?: number,
) {
  const limit = threshold / (physicalScale ?? 1);
  const distance = pane.scrollHeight - pane.clientHeight - pane.scrollTop;
  const uncertainty = rangeProbeTolerance(pane);
  if (distance < limit - uncertainty) return true;
  if (distance > limit + uncertainty && !hasRetainedOverflow(pane))
    return false;
  // At the cutoff or during a shrink, probe the natural maximum offscreen.
  const maximum = clampedTimelineOffset(pane, pane.scrollHeight);
  const exact = maximum === undefined ? distance : maximum - pane.scrollTop;
  if (physicalScale !== undefined)
    return Math.round(exact * physicalScale) <= threshold;
  // CSSOM can expose two float32 offsets whose subtraction crosses the inclusive
  // cutoff. Allow their rounding error, bounded below one physical scroll step.
  const rounding = Math.min(
    (Math.abs(pane.scrollTop) + Math.abs(maximum ?? pane.scrollTop)) * 2 ** -24,
    0.5 / timelinePixelScale(pane),
  );
  return exact <= limit + rounding;
}

function followsLiveEnd(pane: HTMLElement) {
  if (!isReadingVisible(pane)) return false;
  const saved = observedScroll.get(pane);
  return saved && isTimelineScrollPosition(pane, saved)
    ? saved.withinFollowDistance
    : isWithinFollowDistance(pane);
}

type RowIdentity = {
  id: string;
  localId?: string;
  outgoing?: unknown;
  createAt: number;
};

function sameRow(a: RowIdentity, b: RowIdentity) {
  return (
    a.id === b.id ||
    a.id === b.localId ||
    a.localId === b.id ||
    (a.localId !== undefined && a.localId === b.localId)
  );
}

// A later send can still be pending when the first one is confirmed.
// The bounded history projection can also arrive a commit after the receipt.
function hasReceipt(
  previous: readonly RowIdentity[],
  next: readonly RowIdentity[],
) {
  if (!next.some((row) => row.localId && !row.outgoing)) return false;
  const before = new Map(previous.map((row) => [row.id, row]));
  const changedStart = previous[0]?.id !== next[0]?.id;
  return next.some(
    (row) =>
      !row.outgoing &&
      row.localId &&
      (before.get(row.localId)?.outgoing ||
        (changedStart && before.get(row.id)?.localId === row.localId)),
  );
}

// A receipt can cross another send without changing that send's index.
// Use a row only when the same messages are below it in both projections.
function receiptEndAnchor(
  pane: HTMLElement,
  previous: readonly RowIdentity[],
  next: readonly RowIdentity[],
) {
  const count = Math.min(previous.length, next.length);
  const unmatched = new Set<string>();
  function visit(row: RowIdentity) {
    // Each attempt appears once in each projection, pending or published.
    const id = row.localId ?? row.id;
    if (!unmatched.delete(id)) unmatched.add(id);
  }
  for (let offset = 1; offset <= count; offset++) {
    const row = previous[previous.length - offset];
    const projected = next[next.length - offset];
    if (!unmatched.size && sameRow(row, projected))
      return pane.querySelector<HTMLElement>(
        `[data-post-id="${CSS.escape(row.id)}"]`,
      );
    visit(row);
    visit(projected);
  }
}

// A receipt can evict a fractional-height row from the opposite end
// of a bounded window. The engine rounds its new scroll limit. Keep the
// last line at its previous screen coordinate without moving that limit.
export function captureReceiptPosition(
  pane: HTMLElement,
  previous: readonly RowIdentity[],
  next: readonly RowIdentity[],
) {
  if (previous === next) return;
  const nextTail = next.at(-1);
  // Start each new send at the natural end so successive fractional
  // receipts cannot accumulate a permanent inset.
  if (nextTail?.outgoing && !previous.some((row) => sameRow(row, nextTail))) {
    const start = pane.firstElementChild,
      end = pane.lastElementChild;
    if (
      start instanceof HTMLElement &&
      end instanceof HTMLElement &&
      start.style.marginBottom &&
      withinEndDistance(pane, 0)
    )
      return {
        atEnd: true,
        restore: () => {
          start.style.marginBottom = "";
          end.style.marginTop = "";
        },
      };
    return;
  }
  if (!hasReceipt(previous, next) || !pane.clientHeight || pane.scrollTop <= 0)
    return;
  const viewport = pane.getBoundingClientRect();
  // After a manual scroll, preserve the reader's visible row. The
  // outgoing article may already be below the viewport.
  const atEnd = withinEndDistance(pane, 0);
  const row = atEnd
    ? receiptEndAnchor(pane, previous, next)
    : firstVisibleTimelineRow(
        pane.querySelectorAll<HTMLElement>("article[data-post-id]"),
        viewport,
      )?.row;
  const id = row?.dataset.postId;
  if (!row || !id) return;
  const targetId = next.find(
    (item) => item.id === id || item.localId === id,
  )?.id;
  if (!targetId) return;
  const before = row.getBoundingClientRect();
  const end = pane.lastElementChild;
  if (!(end instanceof HTMLElement)) return;
  const remaining = atEnd
    ? end.getBoundingClientRect().top - before.top
    : undefined;
  const zoom = timelineZoom(pane);
  // Only reconcile the same destination. An opening at the end can
  // still need fractional compensation. A new send resets it above.
  const restore = (destination?: "end" | "target") => {
    if (
      destination === "target" ||
      (destination === "end" && !atEnd) ||
      !pane.isConnected ||
      pane.scrollTop <= 0 ||
      timelineZoom(pane) !== zoom
    )
      return;
    const confirmed =
      row.isConnected && row.dataset.postId === targetId
        ? row
        : pane.querySelector<HTMLElement>(
            `[data-post-id="${CSS.escape(targetId)}"]`,
          );
    if (!confirmed) return;
    const after = confirmed.getBoundingClientRect();
    const bounds = pane.getBoundingClientRect();
    if (
      end !== pane.lastElementChild ||
      // After a reorder, a stable neighbor can hide growth below it.
      // Only compensate rounding when the entire suffix kept its height.
      (remaining !== undefined &&
        Math.abs(end.getBoundingClientRect().top - after.top - remaining) >
          0.01) ||
      after.height !== before.height ||
      bounds.height !== viewport.height ||
      bounds.width !== viewport.width
    )
      return;
    const shift = (before.top - viewport.top - (after.top - bounds.top)) / zoom;
    const start = pane.firstElementChild;
    // At low zoom WebKit can also truncate the manual anchor write.
    const tolerance = atEnd
      ? scrollRangeRounding(pane)
      : rangeProbeTolerance(pane);
    if (
      !shift ||
      Math.abs(shift) > tolerance ||
      !(start instanceof HTMLElement)
    )
      return;
    const offset = (parseFloat(start.style.marginBottom) || 0) + shift;
    if (Math.abs(offset) > tolerance || offset > 2) return;
    // Transfer only the rounding remainder between the two range
    // markers. Their separation, scroll range and reading order stay intact.
    start.style.marginBottom = `${offset}px`;
    end.style.marginTop = `${-offset}px`;
    return true;
  };
  return { atEnd, restore };
}

/** An ordinary layout update keeps its existing anchor. Only an append chooses a new position. */
export function appendedMessagePosition(
  pane: HTMLElement,
  previous: readonly RowIdentity[],
  next: readonly RowIdentity[],
  compareMissingTail = (a: RowIdentity, b: RowIdentity) =>
    a.createAt - b.createAt,
  followWhileHidden?: boolean,
) {
  const prior = previous.at(-1),
    tail = next.at(-1);
  if (
    !tail ||
    previous === next ||
    (!isReadingVisible(pane) && followWhileHidden === undefined) ||
    (prior && !prior.outgoing && !tail.outgoing && sameRow(prior, tail))
  )
    return;
  // Published replies may arrive immediately before a pending local message.
  // Match confirmations to the pending row even if several arrive in one commit.
  let published = prior;
  for (let i = previous.length - 2; published?.outgoing; i--)
    published = previous[i];
  const boundary = published
    ? next.findIndex((row) => sameRow(row, published))
    : -1;
  const known = new Set(
    previous.flatMap((row) => (row.localId ? [row.id, row.localId] : [row.id])),
  );
  const added = next
    .slice(boundary + 1)
    .some(
      (row) =>
        (boundary >= 0 ||
          !published ||
          compareMissingTail(row, published) > 0) &&
        !known.has(row.id) &&
        !(row.localId && known.has(row.localId)),
    );
  if (!added) return;
  const follow = isReadingVisible(pane)
    ? followsLiveEnd(pane)
    : followWhileHidden;
  return follow ? "end" : "anchor";
}

export function firstVisibleTimelineRow(
  rows: ArrayLike<HTMLElement>,
  bounds: DOMRect,
  entranceY?: (row: HTMLElement) => number,
) {
  let start = 0;
  let end = rows.length;
  let first:
    | { index: number; row: HTMLElement; top: number; shift: number }
    | undefined;
  let scan = false;
  while (start < end) {
    // Check the first row before splitting the range.
    const index = start === 0 || scan ? start : Math.floor((start + end) / 2);
    const row = rows[index];
    const box = row.getBoundingClientRect();
    if (
      index !== start &&
      (!box.height || row.parentElement?.hasAttribute("data-post-id"))
    ) {
      // A missing box or a nested system event cannot rule out earlier rows.
      scan = true;
      continue;
    }
    // Thread anchors follow layout position throughout the entrance animation.
    const shift = entranceY?.(row) ?? 0;
    if (box.bottom - shift <= bounds.top) {
      start = index + 1;
    } else {
      end = index;
      const top = box.top - shift;
      first = top < bounds.bottom ? { index, row, top, shift } : undefined;
    }
  }
  return first;
}

export function measureTimeline(
  pane: HTMLElement,
  followEnd = false,
  row?: HTMLElement,
) {
  const atBottom = isReadingVisible(pane) && isTimelineAtEnd(pane);
  const anchors: Anchor[] = [];
  const place = { atBottom, top: pane.scrollTop, anchors };
  if (followEnd && atBottom) return place;
  const bounds = pane.getBoundingClientRect();
  if (bounds.bottom <= bounds.top) return place;
  const zoom = timelineZoom(pane);
  const rows = row
    ? [row]
    : pane.querySelectorAll<HTMLElement>("[data-post-id]");
  function addAnchor(row: HTMLElement, top: number) {
    const id = row.dataset.postId;
    if (id)
      anchors.push({
        id,
        offset: (top - bounds.top) / zoom,
        published: !row.hasAttribute("data-outgoing"),
      });
  }
  let start = 0;
  // Reaction and history reads use painted coordinates. While replies slide
  // into place these can be out of order, so retain the forward scan.
  if (!row && !pane.hasAttribute("data-selection-motion")) {
    const first = firstVisibleTimelineRow(rows, bounds);
    if (!first) return place;
    addAnchor(first.row, first.top);
    start = first.index + 1;
  }
  for (let i = start; i < rows.length; i++) {
    const current = rows[i];
    const box = current.getBoundingClientRect();
    if (box.top >= bounds.bottom) break;
    if (box.bottom > bounds.top) addAnchor(current, box.top);
  }
  return place;
}

export type TimelinePlace = ReturnType<typeof measureTimeline>;

export type TimelineScrollCorrection = {
  top: number;
  remainder: number;
  clamped?: boolean;
};

export function restoreTimelineAnchor(
  pane: HTMLElement,
  row: HTMLElement,
  place: { top?: number; offset: number; keepVisible?: boolean },
  correction?: TimelineScrollCorrection,
): TimelineScrollCorrection {
  // WebKit quantizes scrollTop. Carry the unapplied fraction while the reader stays put.
  const remainder =
    correction && correction.top === place.top ? correction.remainder : 0;
  const box = row.getBoundingClientRect();
  const viewport = pane.getBoundingClientRect();
  const zoom = timelineZoom(pane);
  const offset = (box.top - viewport.top) / zoom;
  // A keyboard or taller card can put the old offset outside the new pane.
  // Keep the entire target (or the same slice of an oversized post) visible.
  const room = (viewport.height - box.height) / zoom;
  let wanted = place.offset;
  if (place.keepVisible) {
    const inset = dateInset(row, viewport.height) / zoom;
    wanted =
      room < 0 && place.offset < 0
        ? Math.max(room, place.offset)
        : Math.max(inset, Math.min(place.offset, room));
  }
  const current = pane.scrollTop;
  if (offset === wanted) return { top: current, remainder };
  const desired = current + (offset - wanted) + remainder;
  const maximum = pane.scrollHeight - pane.clientHeight;
  const target = Math.min(Math.max(0, desired), maximum);
  // A new anchor has no previous scroll position. Let the browser clamp
  // it to the physical end, which can exceed the rounded CSSOM range.
  // Restoring an existing anchor must not repeat a clipped write there.
  if (desired > maximum) {
    if (place.top === undefined || current < maximum)
      setTimelineScrollTop(pane, desired);
  } else if (target !== current) setTimelineScrollTop(pane, target);
  // WebKit can truncate a fractional write. Prefer the nearer integer only
  // when the engine dropped the fraction and we cannot snap to the live end.
  const applied = pane.scrollTop;
  if (
    target - applied > 0.5 &&
    applied === Math.floor(target) &&
    applied + 1 < maximum - scrollRangeRounding(pane)
  )
    setTimelineScrollTop(pane, applied + 1);
  const top = pane.scrollTop;
  return {
    top,
    // A clipped write ends at the physical boundary. Carry only quantization
    // from a reachable target into the next layout correction.
    remainder: target !== desired ? 0 : target - top,
    clamped: Math.abs(target - desired) > 1,
  };
}

export type ReadingPosition = "latest" | readonly string[];

export function readingPosition(
  pane: HTMLElement,
  latest: boolean,
  purpose: "bookmark" | "commit" = "bookmark",
): ReadingPosition {
  if (purpose === "commit" && latest && followsLiveEnd(pane)) return "latest";
  const bookmarkEnd = purpose === "bookmark" && latest;
  const place = measureTimeline(pane, bookmarkEnd);
  if (place.atBottom && bookmarkEnd) return "latest";
  const published = place.anchors
    .filter((anchor) => anchor.published)
    .map((anchor) => anchor.id);
  // A viewport filled by an outgoing post still belongs to the live end.
  // The DOM scroller keeps its local ID as the visual anchor.
  return latest && !published.length && place.anchors.length
    ? "latest"
    : published;
}
