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
      const zoom = pane.currentCSSZoom ?? 1;
      const height = header.getBoundingClientRect().height / zoom;
      const preferredTop = preferred + height;
      const box = row.getBoundingClientRect();
      const available = pane.clientHeight - preferredTop;
      // In a low pane, reserve the full heading only if the leading
      // content still fits. Otherwise leave half the pane for reading.
      const fallback =
        pane.clientHeight - Math.min(box.height / zoom, pane.clientHeight / 2);
      if (preferredTop <= fallback) return preferredTop;
      const bounds = available > 0 && replyContentBounds(pane, row);
      if (bounds) {
        const bottom = firstLineBottom(bounds.content);
        if (bottom !== undefined && bottom - box.top <= available * zoom)
          return preferredTop;
      }
      return fallback;
    }
    previous = previous.previousElementSibling;
  }
  return base;
}

// A continuation can put the pin above the message. Once the divider
// splits the group, the pin moves into the heading alongside the author.
export function replyContentBounds(pane: HTMLElement, row: HTMLElement) {
  const body = row.querySelector(":scope > .timeline-post-body");
  const content =
    body?.querySelector(".post-body-disclosure .published-post") ??
    body?.querySelector(":scope > :not(header):not(.timeline-pin)");
  if (!content) return;
  const zoom = pane.currentCSSZoom ?? 1;
  const box = content.getBoundingClientRect();
  return {
    inset: (box.top - row.getBoundingClientRect().top) / zoom,
    box,
    content,
  };
}

// Measure inline boxes and formula wrappers as units. The wrapper also
// accounts for a clipped mobile preview. Walking into KaTeX would treat
// its MathML copy, numerator and denominator as separate lines.
function* lineFragments(
  parent: Element,
  range: Range,
): Generator<DOMRect | HTMLTableRowElement> {
  for (const child of parent.childNodes) {
    if (child instanceof Text && child.data.trim()) {
      range.selectNodeContents(child);
      const rects = range.getClientRects();
      for (let i = 0; i < rects.length; i++) yield rects[i];
    } else if (child instanceof Element) {
      const { display, visibility } = getComputedStyle(child);
      if (display === "none" || visibility === "hidden") continue;
      if (child instanceof HTMLTableRowElement) yield child;
      else if (
        display.startsWith("inline-") ||
        child.firstElementChild?.hasAttribute("data-formula") ||
        child.matches("img, svg, video, canvas")
      )
        yield child.getBoundingClientRect();
      else yield* lineFragments(child, range);
    }
  }
}

// Quoted headings can have their own padding and font. Only measure
// individual fragments when clearing the date could clip the content.
function firstLineBottom(
  content: Element,
  range = content.ownerDocument.createRange(),
): number | undefined {
  let first: DOMRect | undefined;
  let bottom: number | undefined;
  for (const fragment of lineFragments(content, range)) {
    if (fragment instanceof HTMLTableRowElement) {
      if (first) break;
      // Each cell starts a separate line. A second line in one column
      // must neither hide a taller neighbor nor count as its first line.
      for (const cell of fragment.cells) {
        const edge = firstLineBottom(cell, range);
        if (edge !== undefined && (bottom === undefined || edge > bottom))
          bottom = edge;
      }
      return bottom ?? fragment.getBoundingClientRect().bottom;
    }
    if (!fragment.width || !fragment.height) continue;
    if (first && fragment.top >= first.bottom) break;
    first ??= fragment;
    if (bottom === undefined || fragment.bottom > bottom)
      bottom = fragment.bottom;
  }
  return bottom;
}

export function confirmedReplyOffset(
  pane: HTMLElement,
  row: HTMLElement,
  offset: number,
  previousInset: number,
  manual: boolean,
) {
  const bounds = replyContentBounds(pane, row);
  if (!bounds) return offset;
  const { inset, box, content } = bounds;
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
  if (clear <= wanted) return wanted;
  // Leave the entire first line visible. A short reply can fit even when
  // its text starts very close to the bottom of the pane.
  const available = (pane.clientHeight - clear - inset) * zoom;
  if (available <= 0) return wanted;
  if (box.height <= available) return clear;
  const bottom = firstLineBottom(content);
  return bottom !== undefined && bottom <= box.top + available ? clear : wanted;
}
