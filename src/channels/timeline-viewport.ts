import type { RefObject } from "react";

export type TimelineViewport = RefObject<HTMLElement | null>;
type Anchor = { id: string; offset: number; published: boolean };

// A browser scroll event does not distinguish an app-requested jump from a
// native scroll. Record the applied (possibly clamped) offset at each write.
const scrollOffsets = new WeakMap<HTMLElement, number>();

// Scroll dimensions are integers, but engines can expose fractional offsets.
export function isTimelineScrollPosition(pane: HTMLElement, top: number) {
  const end = Math.max(0, pane.scrollHeight - pane.clientHeight);
  return Math.abs(pane.scrollTop - Math.min(top, end)) <= 1;
}

// WebKit can send the scroll from a shrinking range before ResizeObserver.
export function isTimelineRangeClamp(
  pane: HTMLElement,
  previous: number | undefined,
) {
  return (
    previous !== undefined &&
    pane.scrollTop < previous &&
    previous >= Math.max(0, pane.scrollHeight - pane.clientHeight) - 1 &&
    isTimelineScrollPosition(pane, previous)
  );
}

export function observeTimelineContent(
  resize: ResizeObserver,
  prior: Set<Element>,
  pane: HTMLElement,
  rows: string,
) {
  const next = new Set([...pane.children, ...pane.querySelectorAll(rows)]);
  for (const element of prior)
    if (!next.has(element)) resize.unobserve(element);
  for (const element of next) if (!prior.has(element)) resize.observe(element);
  return next;
}

export function observeTimelineOffset(pane: HTMLElement) {
  const top = pane.scrollTop;
  const previous = scrollOffsets.get(pane) ?? top;
  scrollOffsets.set(pane, top);
  if (top === previous) return 0;
  // Layout can shorten the scroll range before either observer sees it.
  // Only movement within the range that still exists belongs to the reader.
  const end = Math.max(0, pane.scrollHeight - pane.clientHeight);
  return Math.min(end, Math.max(0, top)) - Math.min(end, Math.max(0, previous));
}

export function setTimelineScrollTop(pane: HTMLElement, top: number) {
  pane.scrollTop = top;
  scrollOffsets.set(pane, pane.scrollTop);
}

export function isReadingVisible(pane: HTMLElement) {
  return pane.ownerDocument.visibilityState === "visible";
}

export function isTimelineAtEnd(pane: HTMLElement) {
  return pane.scrollHeight - pane.clientHeight - pane.scrollTop <= 2;
}

export function measureTimeline(
  pane: HTMLElement,
  followEnd = false,
  row?: HTMLElement,
) {
  const atBottom = isReadingVisible(pane) && isTimelineAtEnd(pane);
  if (followEnd && atBottom)
    return { atBottom, top: pane.scrollTop, anchors: [] };
  const bounds = pane.getBoundingClientRect();
  const anchors: Anchor[] = [];
  const rows = row
    ? [row]
    : pane.querySelectorAll<HTMLElement>("[data-post-id]");
  for (const row of rows) {
    const box = row.getBoundingClientRect();
    if (box.top >= bounds.bottom) break;
    const id = row.dataset.postId;
    if (id && box.bottom > bounds.top)
      anchors.push({
        id,
        offset: box.top - bounds.top,
        published: !row.hasAttribute("data-outgoing"),
      });
  }
  return {
    atBottom,
    top: pane.scrollTop,
    anchors,
  };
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
  place: { top: number; offset: number },
  correction?: TimelineScrollCorrection,
): TimelineScrollCorrection {
  // WebKit quantizes scrollTop. Carry the unapplied fraction while the reader stays put.
  const remainder = correction?.top === place.top ? correction.remainder : 0;
  const offset =
    row.getBoundingClientRect().top - pane.getBoundingClientRect().top;
  const current = pane.scrollTop;
  if (offset === place.offset) return { top: current, remainder };
  const desired = current + offset - place.offset + remainder;
  const target = Math.min(
    Math.max(0, desired),
    pane.scrollHeight - pane.clientHeight,
  );
  if (target !== current) setTimelineScrollTop(pane, target);
  const top = pane.scrollTop;
  return {
    top,
    remainder: target - top,
    clamped: Math.abs(target - desired) > 1,
  };
}

export type ReadingPosition = "latest" | readonly string[];

export function readingPosition(
  pane: HTMLElement,
  latest: boolean,
): ReadingPosition {
  const place = measureTimeline(pane, latest);
  if (place.atBottom && latest) return "latest";
  const published = place.anchors
    .filter((anchor) => anchor.published)
    .map((anchor) => anchor.id);
  // A viewport filled by an outgoing post still belongs to the live end.
  // The DOM scroller keeps its local ID as the visual anchor.
  return latest && !published.length && place.anchors.length
    ? "latest"
    : published;
}
