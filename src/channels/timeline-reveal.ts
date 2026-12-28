import { motionPreference } from "../appearance/motion.ts";
import {
  isReadingVisible,
  leadingTimelineContent,
} from "./timeline-viewport.ts";

export function revealTimelinePart(
  motion: MediaQueryList,
  node: Element,
  frames: Keyframe[],
  active?: Set<() => void>,
) {
  const animation = node.animate?.(frames, {
    duration: 180,
    easing: "ease-out",
  });
  if (!animation) return;
  const document = node.ownerDocument;
  const detach = () => {
    active?.delete(stop);
    document.removeEventListener("visibilitychange", stop);
    motion.removeEventListener?.("change", stop);
  };
  const stop = () => {
    detach();
    animation.cancel();
  };
  active?.add(stop);
  document.addEventListener("visibilitychange", stop);
  motion.addEventListener?.("change", stop);
  animation.onfinish = detach;
  animation.oncancel = detach;
  return stop;
}

export class UnreadReveal {
  private readonly active = new Set<() => void>();

  cancel() {
    for (const stop of this.active) stop();
  }

  // Reveal only a boundary added to an already visible post. A new visit,
  // a jump to another window or a hidden confirmation starts fully visible.
  capture(pane: HTMLElement, id: string, paneVisible: () => boolean) {
    const motion = motionPreference();
    if (
      !paneVisible() ||
      !motion?.matches ||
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
          !paneVisible() ||
          !motion?.matches ||
          // Both rectangles are already in viewport CSS pixels, including zoom.
          Math.abs(content.getBoundingClientRect().top - top) > 1
        )
          return;
        const bounds = divider.getBoundingClientRect();
        const frame = pane.getBoundingClientRect();
        if (bounds.top < frame.top || bounds.bottom > frame.bottom) return;
        const fade = (node: Element) =>
          revealTimelinePart(
            motion,
            node,
            [{ opacity: 0 }, { opacity: 1 }],
            this.active,
          );
        fade(divider);
        if (grouped && !row.hasAttribute("data-continuation")) {
          // The permalink and menu were already available in the continuation.
          for (const piece of row.querySelectorAll(
            ":scope > .timeline-avatar, :scope > .timeline-post-body > header > .timeline-author-line > strong",
          ))
            fade(piece);
        }
      });
  }
}
