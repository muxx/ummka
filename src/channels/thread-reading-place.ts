import { threadReplyEntranceY } from "./thread-selection-motion.ts";
import { dateInset, firstVisibleTimelineRow } from "./timeline-viewport.ts";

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

// Reserve room by placing the saved continuation lower in the viewport.
// The preceding replies fill that space. The group already has a rendered
// heading with this author's name, status and current text scale.
export function threadPreviewInset(pane: HTMLElement, row: HTMLElement) {
  const preferred = 64;
  const base = Math.min(preferred, pane.clientHeight / 5);
  if (!row.hasAttribute("data-continuation")) return base;
  let previous = row.closest(".thread-reply")?.previousElementSibling;
  while (previous?.classList.contains("thread-reply")) {
    const post = previous.querySelector(":scope > article");
    if (!post?.hasAttribute("data-continuation")) {
      const header = post?.querySelector(".timeline-post-body > header");
      if (!header) break;
      const height =
        header.getBoundingClientRect().height / (pane.currentCSSZoom ?? 1);
      // Leave at least half the viewport for reading, even in a short pane.
      return Math.min(preferred + height, pane.clientHeight / 2);
    }
    previous = previous.previousElementSibling;
  }
  return base;
}

// A continuation can put the pin above the message. Once the divider
// splits the group, the pin moves into the heading alongside the author.
export function replyContentInset(pane: HTMLElement, row: HTMLElement) {
  const body = row.querySelector(":scope > .timeline-post-body");
  const content =
    body?.querySelector(".post-body-disclosure .published-post") ??
    body?.querySelector(":scope > :not(header):not(.timeline-pin)");
  if (!content) return;
  return (
    (content.getBoundingClientRect().top - row.getBoundingClientRect().top) /
    (pane.currentCSSZoom ?? 1)
  );
}

export function confirmedReplyOffset(
  pane: HTMLElement,
  row: HTMLElement,
  offset: number,
  previousInset: number,
  manual: boolean,
) {
  const inset = replyContentInset(pane, row);
  if (inset === undefined) return offset;
  const wanted = offset + previousInset - inset;
  const marker = row.previousElementSibling;
  if (manual || !marker?.hasAttribute("data-live-unread")) return wanted;

  // If a wrapped heading needs more space than predicted, keep the divider
  // below the sticky date unless that would push the text out of view.
  const zoom = pane.currentCSSZoom ?? 1;
  const date = dateInset(row, pane.clientHeight * zoom);
  const gap =
    row.getBoundingClientRect().top - marker.getBoundingClientRect().top;
  const clear = Math.ceil((date + gap) / zoom);
  return clear + inset <= pane.clientHeight * 0.8
    ? Math.max(wanted, clear)
    : wanted;
}
