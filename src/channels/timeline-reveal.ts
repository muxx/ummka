import { motionPreference } from "../appearance/motion.ts";
import {
  isReadingVisible,
  leadingTimelineContent,
} from "./timeline-viewport.ts";

export const timelineRevealTiming = { duration: 180, easing: "ease-out" };

// Reveal only a boundary added to an already visible post. A new visit,
// a jump to another window or a hidden confirmation starts fully visible.
export function captureUnreadReveal(pane: HTMLElement, id: string) {
  if (
    !motionPreference()?.matches ||
    !isReadingVisible(pane) ||
    !pane.animate ||
    pane.querySelector("[data-live-unread]")
  )
    return;
  const row = pane.querySelector<HTMLElement>(
    `article[data-post-id="${CSS.escape(id)}"]`,
  );
  if (!row) return;
  const content = leadingTimelineContent(row);
  if (!content) return;
  const viewport = pane.getBoundingClientRect();
  const top = content.getBoundingClientRect().top;
  if (top < viewport.top || top >= viewport.bottom) return;
  const grouped = row.hasAttribute("data-continuation");

  // Wait for the parent's layout effects as well as the feed's own placement.
  return () =>
    queueMicrotask(() => {
      const divider = row.previousElementSibling;
      if (
        !content.isConnected ||
        !row.contains(content) ||
        !pane.contains(row) ||
        !isReadingVisible(pane) ||
        !divider?.hasAttribute("data-live-unread") ||
        !motionPreference()?.matches ||
        // Fractional line boxes and rounded WebKit scroll offsets can differ
        // by slightly more than a pixel at increased text sizes.
        Math.abs(content.getBoundingClientRect().top - top) > 2
      )
        return;
      const bounds = divider.getBoundingClientRect();
      const frame = pane.getBoundingClientRect();
      if (bounds.top < frame.top || bounds.bottom > frame.bottom) return;
      const fade = (node: Element) =>
        node.animate([{ opacity: 0 }, { opacity: 1 }], timelineRevealTiming);
      fade(divider);
      if (grouped && !row.hasAttribute("data-continuation")) {
        // The action menu already existed in the continuation.
        for (const piece of row.querySelectorAll(
          ":scope > .timeline-avatar, :scope > .timeline-post-body > header > .timeline-author-line",
        ))
          fade(piece);
      }
    });
}
