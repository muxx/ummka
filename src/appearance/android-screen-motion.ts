import { motionPreference } from "./motion.ts";

export function visibleAndroidPane(panes: Element) {
  return Array.from(panes.children).find(
    (child): child is HTMLElement =>
      child instanceof HTMLElement &&
      child.offsetWidth > 0 &&
      !child.matches(".pane-resizer"),
  );
}

export function animateAndroidScreen(
  screen: HTMLElement,
  direction: "forward" | "back" | "switch",
) {
  if (!motionPreference()?.matches) return;
  const duration =
    direction === "switch" ? 120 : direction === "back" ? 180 : 200;
  const frames: Keyframe[] = [{ opacity: 0.4 }, { opacity: 1 }];
  if (direction !== "switch") {
    frames[0].translate = direction === "forward" ? "24px 0" : "-24px 0";
    frames[1].translate = "0 0";
  }
  const animation = screen.animate(frames, {
    duration,
    easing: "cubic-bezier(.2,0,0,1)",
  });
  return () => animation.cancel();
}
