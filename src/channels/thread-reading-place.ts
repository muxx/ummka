import { threadReplyEntranceY } from "./thread-selection-motion.ts";
import { firstVisibleTimelineRow } from "./timeline-viewport.ts";

export function firstVisibleThreadReply(pane: HTMLElement, bounds: DOMRect) {
  if (bounds.bottom <= bounds.top) return;
  const zoom = pane.currentCSSZoom ?? 1;
  return firstVisibleTimelineRow(
    pane.querySelectorAll<HTMLElement>(".thread-reply [data-post-id]"),
    bounds,
    (row) => threadReplyEntranceY(row) * zoom,
  );
}

export function visibleThreadReplyOffset(
  pane: HTMLElement,
  row: HTMLElement,
  bounds: DOMRect,
) {
  const box = row.getBoundingClientRect();
  const zoom = pane.currentCSSZoom ?? 1;
  const offset = (box.top - bounds.top) / zoom - threadReplyEntranceY(row);
  if (offset < bounds.height / zoom && offset + box.height / zoom > 0)
    return offset;
}
