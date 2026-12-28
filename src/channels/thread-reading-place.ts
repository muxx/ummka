import { threadReplyEntranceY } from "./thread-selection-motion.ts";
import { timelineZoom } from "./timeline-scroll-range.ts";
import {
  dateInset,
  firstVisibleTimelineRow,
  leadingTimelineContent,
} from "./timeline-viewport.ts";

export function firstVisibleThreadReply(pane: HTMLElement, bounds: DOMRect) {
  if (bounds.bottom <= bounds.top) return;
  const zoom = timelineZoom(pane);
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
  const zoom = timelineZoom(pane);
  const offset = (box.top - bounds.top) / zoom - threadReplyEntranceY(row);
  if (offset < bounds.height / zoom && offset + box.height / zoom > 0)
    return offset;
}

const preferredReplyTop = 64;
function replyTop(pane: HTMLElement) {
  return Math.min(preferredReplyTop, pane.clientHeight / 5);
}

// A preview places the reply before the divider exists. If both pages
// arrive together, use the same reading line and subtract the divider.
export function threadUnreadInset(pane: HTMLElement, marker: HTMLElement) {
  const row = marker.nextElementSibling;
  const base = replyTop(pane);
  if (!(row instanceof HTMLElement) || !row.hasAttribute("data-post-id"))
    return base;
  const zoom = timelineZoom(pane);
  const box = row.getBoundingClientRect();
  const gap = (box.top - marker.getBoundingClientRect().top) / zoom;
  if (!box.height || gap <= 0) return base;
  return readableReplyOffset(pane, row, gap) - gap;
}

// Reserve room by placing the saved continuation lower in the viewport.
// The preceding replies fill that space. The group already has a rendered
// heading with this author's name, status and current text scale.
export function threadPreviewInset(pane: HTMLElement, row: HTMLElement) {
  const base = replyTop(pane);
  if (!row.hasAttribute("data-continuation")) return base;
  let previous = row.closest(".thread-reply")?.previousElementSibling;
  while (previous?.classList.contains("thread-reply")) {
    const post = previous.querySelector<HTMLElement>(":scope > article");
    if (post && !post.hasAttribute("data-continuation")) {
      const header = post.querySelector(".timeline-post-body > header");
      if (!header) break;
      const zoom = timelineZoom(pane);
      const height = header.getBoundingClientRect().height / zoom;
      // Splitting the group also changes the padding around the body.
      const expanded = replyContentBounds(pane, post);
      const compact = replyContentBounds(pane, row);
      const preferredTop =
        expanded?.box.height && compact?.box.height
          ? base + expanded.inset - compact.inset
          : preferredReplyTop + height;
      const box = row.getBoundingClientRect();
      const available = pane.clientHeight - preferredTop;
      // In a low pane, reserve the full heading only if the leading
      // content still fits. Otherwise leave half the pane for reading.
      const fallback =
        pane.clientHeight - Math.min(box.height / zoom, pane.clientHeight / 2);
      if (preferredTop <= fallback) return preferredTop;
      const bounds = available > 0 && compact;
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
  const content = leadingTimelineContent(row);
  if (!content) return;
  const zoom = timelineZoom(pane);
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
  previousInset: number | undefined,
  manual: boolean,
) {
  const marker = row.previousElementSibling;
  if (previousInset !== undefined && !leadingTimelineContent(row))
    return offset;
  // The preceding header is only a prediction. A pin, edit or long name
  // can wrap it differently from the confirmed reply's own header.
  if (!manual && marker?.hasAttribute("data-live-unread")) {
    const gap =
      (row.getBoundingClientRect().top - marker.getBoundingClientRect().top) /
      timelineZoom(pane);
    if (gap > 0) return readableReplyOffset(pane, row, gap);
  }
  if (previousInset === undefined) return offset;
  const bounds = replyContentBounds(pane, row);
  return bounds ? offset + previousInset - bounds.inset : offset;
}

// Leave the whole leading line visible. In a short pane a wrapped heading
// can use up the available space even without the date or divider.
function readableReplyOffset(pane: HTMLElement, row: HTMLElement, gap: number) {
  const wanted = replyTop(pane);
  const zoom = timelineZoom(pane);
  const date = dateInset(row, Infinity) / zoom;
  const clear = Math.max(wanted, Math.ceil(date + gap));
  const box = row.getBoundingClientRect();
  if (clear + box.height / zoom <= pane.clientHeight) return clear;
  const bounds = replyContentBounds(pane, row);
  if (!bounds?.box.height) return wanted;
  if (bounds.box.bottom <= box.top + (pane.clientHeight - clear) * zoom)
    return clear;
  // A text range excludes the leading above and below the glyphs.
  const lineHeight = Number.parseFloat(
    getComputedStyle(bounds.content).lineHeight,
  );
  const line = Number.isFinite(lineHeight)
    ? Math.min(bounds.box.height, lineHeight * zoom)
    : 0;
  const bottom = Math.max(
    bounds.box.top + line,
    firstLineBottom(bounds.content) ?? bounds.box.bottom,
  );
  const limit = Math.floor(pane.clientHeight - (bottom - box.top) / zoom);
  if (clear <= limit) return clear;
  // A compact system message can start under the date even at the
  // preferred inset. Give the first line priority over the divider.
  const readable = Math.max(wanted, Math.ceil(date - bounds.inset));
  // Leave a layout pixel for fractional scroll quantization at the fold.
  return Math.min(readable, Math.max(-bounds.inset, limit - 1));
}
