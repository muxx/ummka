import "./anchored-menu.css";

type MenuAnchor = {
  element: HTMLElement;
  align: "left" | "right";
};

const edge = 8;
const gap = 4;
const compactAttribute = "data-anchored-menu-compact";

export function observeAnchoredMenu(
  menu: HTMLElement,
  getAnchor: () => MenuAnchor | undefined,
  {
    actionSheet,
    belowClearance = edge,
  }: { actionSheet?: () => boolean; belowClearance?: number } = {},
) {
  const viewport = window.visualViewport;
  function position() {
    if (actionSheet?.()) {
      menu.style.removeProperty("left");
      menu.style.removeProperty("top");
      menu.style.removeProperty("--anchored-menu-max-width");
      menu.style.removeProperty("--anchored-menu-max-height");
      menu.removeAttribute(compactAttribute);
      return;
    }
    const anchor = getAnchor();
    if (!anchor) return;
    const rect = anchor.element.getBoundingClientRect();
    const left = viewport?.offsetLeft ?? 0;
    const top = viewport?.offsetTop ?? 0;
    const availableWidth = viewport?.width ?? window.innerWidth;
    const availableHeight = viewport?.height ?? window.innerHeight;
    const right = left + availableWidth;
    const bottom = top + availableHeight;
    const maxWidth = Math.max(0, availableWidth - 2 * edge);
    const maxHeight = Math.max(0, availableHeight - 2 * edge);
    menu.style.setProperty("--anchored-menu-max-width", `${maxWidth}px`);
    menu.style.setProperty("--anchored-menu-max-height", `${maxHeight}px`);
    menu.toggleAttribute(compactAttribute, maxWidth <= 200 || maxHeight <= 144);
    const { width, height } = menu.getBoundingClientRect();
    const below = bottom - rect.bottom;
    const y =
      below >= height + belowClearance || below >= rect.top - top
        ? rect.bottom + gap
        : rect.top - height - gap;
    const x = anchor.align === "right" ? rect.right - width : rect.left;
    menu.style.left = `${Math.max(left + edge, Math.min(x, right - width - edge))}px`;
    menu.style.top = `${Math.max(top + edge, Math.min(y, bottom - height - edge))}px`;
  }
  position();
  const observer = new ResizeObserver(position);
  observer.observe(menu);
  const anchor = getAnchor();
  if (anchor) observer.observe(anchor.element);
  window.addEventListener("resize", position);
  viewport?.addEventListener("resize", position);
  viewport?.addEventListener("scroll", position);
  return () => {
    observer.disconnect();
    window.removeEventListener("resize", position);
    viewport?.removeEventListener("resize", position);
    viewport?.removeEventListener("scroll", position);
  };
}
