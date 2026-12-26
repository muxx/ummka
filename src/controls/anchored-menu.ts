import { coverOverlayScrollbars } from "./overlay-scrollbars.ts";
import "./anchored-menu.css";

type MenuAnchor = {
  element: HTMLElement;
  align: "left" | "right";
};

const edge = 8;
const gap = 4;
const minimumMenuHeight = 64;
const compactAttribute = "data-anchored-menu-compact";

function revealFocusedAction(scrollport: HTMLElement) {
  const active = document.activeElement;
  if (!active || !scrollport.contains(active)) return;
  const action = active.getBoundingClientRect();
  const bounds = scrollport.getBoundingClientRect();
  scrollport.scrollTop +=
    action.height > bounds.height
      ? action.top - bounds.top + (action.height - bounds.height) / 2
      : action.top < bounds.top
        ? action.top - bounds.top
        : Math.max(0, action.bottom - bounds.bottom);
}

export function observeAnchoredMenu(
  menu: HTMLElement,
  getAnchor: () => MenuAnchor | undefined,
  {
    actionSheet,
    background,
    belowClearance = edge,
    onCompactChange,
  }: {
    actionSheet?: () => boolean;
    background?: Element | null;
    belowClearance?: number;
    onCompactChange?: (compact: boolean, focused: Element | null) => void;
  } = {},
) {
  const viewport = window.visualViewport;
  const scrollport = menu.querySelector<HTMLElement>(".anchored-menu__actions");
  let restoreScrollbars: (() => void) | undefined;
  function position() {
    restoreScrollbars?.();
    restoreScrollbars = undefined;
    const wasCompact = menu.hasAttribute(compactAttribute);
    const previousFocus = document.activeElement;
    const sheet = actionSheet?.();
    const anchor = sheet ? undefined : getAnchor();
    if (anchor) menu.setAttribute("data-anchored-menu-positioned", "");
    else menu.removeAttribute("data-anchored-menu-positioned");
    if (sheet) {
      menu.style.removeProperty("left");
      menu.style.removeProperty("top");
      menu.style.removeProperty("--anchored-menu-max-width");
      menu.style.removeProperty("--anchored-menu-max-height");
      menu.removeAttribute(compactAttribute);
      if (wasCompact) onCompactChange?.(false, previousFocus);
      return;
    }
    if (!anchor) return;
    const rect = anchor.element.getBoundingClientRect();
    const left = viewport?.offsetLeft ?? 0;
    const top = viewport?.offsetTop ?? 0;
    const availableWidth = viewport?.width ?? window.innerWidth;
    const availableHeight = viewport?.height ?? window.innerHeight;
    const right = left + availableWidth;
    const bottom = top + availableHeight;
    const verticalEdge = Math.min(
      edge,
      Math.max(0, (availableHeight - minimumMenuHeight) / 2),
    );
    const maxWidth = Math.max(0, availableWidth - 2 * edge);
    const maxHeight = availableHeight - 2 * verticalEdge;
    const short = maxHeight <= 80;
    const focused =
      short && menu.getAttribute(compactAttribute) !== "short"
        ? document.activeElement
        : null;
    menu.style.setProperty("--anchored-menu-max-width", `${maxWidth}px`);
    menu.style.setProperty("--anchored-menu-max-height", `${maxHeight}px`);
    if (maxWidth <= 200 || maxHeight <= 144)
      menu.setAttribute(compactAttribute, short ? "short" : "");
    else menu.removeAttribute(compactAttribute);
    const { width, height } = menu.getBoundingClientRect();
    const below = bottom - rect.bottom;
    const y =
      below >= height + belowClearance || below >= rect.top - top
        ? rect.bottom + gap
        : rect.top - height - gap;
    const x = anchor.align === "right" ? rect.right - width : rect.left;
    menu.style.left = `${Math.max(left + edge, Math.min(x, right - width - edge))}px`;
    menu.style.top = `${Math.max(top + verticalEdge, Math.min(y, bottom - height - verticalEdge))}px`;
    if (focused && menu.contains(focused) && !focused.getClientRects().length)
      menu
        .querySelector<HTMLButtonElement>(
          ".anchored-menu__heading > button:enabled",
        )
        ?.focus({ preventScroll: true });
    if (background)
      restoreScrollbars = coverOverlayScrollbars(menu, "menu", background);
    const compact = menu.hasAttribute(compactAttribute);
    if (compact !== wasCompact) {
      onCompactChange?.(compact, previousFocus);
      if (scrollport) revealFocusedAction(scrollport);
    }
  }
  position();
  let observer: ResizeObserver | undefined;
  if (typeof ResizeObserver === "function") {
    observer = new ResizeObserver((entries) => {
      position();
      if (scrollport && entries.some((entry) => entry.target === scrollport))
        revealFocusedAction(scrollport);
    });
    observer.observe(menu);
    if (background) {
      observer.observe(background);
      // The composer and feed can trade space without resizing their pane.
      for (const child of background.children) observer.observe(child);
    }
    if (scrollport) observer.observe(scrollport);
    const anchor = getAnchor();
    if (anchor) observer.observe(anchor.element);
  }
  window.addEventListener("resize", position);
  viewport?.addEventListener("resize", position);
  viewport?.addEventListener("scroll", position);
  return () => {
    restoreScrollbars?.();
    menu.removeAttribute("data-anchored-menu-positioned");
    observer?.disconnect();
    window.removeEventListener("resize", position);
    viewport?.removeEventListener("resize", position);
    viewport?.removeEventListener("scroll", position);
  };
}
