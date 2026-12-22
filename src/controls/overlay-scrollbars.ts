import { openDialog, watchDialogs } from "./open-dialog.ts";
import "./overlay-scrollbars.css";

// WebKitGTK can paint overlay thumbs above the top layer in software mode.
// Measure the system policy independently of the thumbs we temporarily hide.
export function observeOverlayScrollbars() {
  const probe = document.createElement("div");
  probe.style.cssText =
    "position:fixed;inset:0 auto auto 0;visibility:hidden;width:64px;height:64px;overflow:scroll;scrollbar-width:auto";
  document.body.append(probe);
  const root = document.documentElement;
  let stopWatching: (() => void) | undefined;
  let front: HTMLDialogElement | null = null;
  function updateDialog() {
    const next = stopWatching ? openDialog() : null;
    if (next === front) return;
    front?.removeAttribute("data-front-dialog");
    front = next;
    front?.setAttribute("data-front-dialog", "");
  }
  function measure() {
    const overlay =
      probe.clientWidth > 0 && probe.clientWidth === probe.offsetWidth;
    if (overlay === Boolean(stopWatching)) return;
    root.toggleAttribute("data-overlay-scrollbars", overlay);
    stopWatching?.();
    stopWatching = overlay ? watchDialogs(updateDialog) : undefined;
    updateDialog();
  }
  const sizes = new ResizeObserver(measure);
  sizes.observe(probe);
  measure();
  return () => {
    stopWatching?.();
    sizes.disconnect();
    probe.remove();
    front?.removeAttribute("data-front-dialog");
    root.removeAttribute("data-overlay-scrollbars");
  };
}

// Floating controls can cross pane boundaries. Measure the edges behind
// each control independently, so dismissing a tooltip keeps the menu intact.
export function coverOverlayScrollbars(
  content: HTMLElement,
  layer: "tooltip" | "menu",
  background?: Element,
) {
  const document = content.ownerDocument;
  if (!document.documentElement.hasAttribute("data-overlay-scrollbars")) return;
  const attribute = `data-behind-${layer}`;
  const host = background ?? content.closest("dialog") ?? document.body;
  const scrollable = /^(auto|scroll)$/;
  let covered: Element[] = [];
  function overlaps(area: Element, bounds: DOMRect) {
    // A feed can start overflowing while the control stays open, without
    // changing its box. Check the scroll policy even when it still fits.
    if (content.contains(area)) return false;
    const box = area.getBoundingClientRect();
    if (
      !box.height ||
      !box.width ||
      box.left >= bounds.right ||
      box.right <= bounds.left ||
      box.top >= bounds.bottom ||
      box.bottom <= bounds.top
    )
      return false;
    // The thin GTK thumb is inset from the edge of its scrollport.
    const inset = 6 * (area.currentCSSZoom ?? 1);
    const style = getComputedStyle(area);
    const edge =
      style.direction === "rtl"
        ? box.left + inset >= bounds.left
        : box.right - inset <= bounds.right;
    // Horizontal overflow also computes overflow-y: auto on code and tables.
    // Their exposed thumb stays visible when only the side is covered.
    const horizontal =
      area.scrollWidth > area.clientWidth && scrollable.test(style.overflowX);
    const vertical =
      scrollable.test(style.overflowY) &&
      (!horizontal || area.scrollHeight > area.clientHeight);
    return (
      (vertical && edge) || (horizontal && box.bottom - inset <= bounds.bottom)
    );
  }
  // The feed can scroll under an open channel menu. Only remeasure its
  // scrollports on each scroll, even when it contains thousands of nodes.
  let areas: Element[];
  function refresh() {
    const bounds = content.getBoundingClientRect();
    const next = areas.filter((area) => overlaps(area, bounds));
    for (const area of covered)
      if (!next.includes(area)) area.removeAttribute(attribute);
    for (const area of next)
      if (!covered.includes(area)) area.setAttribute(attribute, "");
    covered = next;
  }
  function collect() {
    areas = [host, ...host.querySelectorAll("*")];
    if (background)
      areas = areas.filter((area) => {
        const style = getComputedStyle(area);
        return (
          scrollable.test(style.overflowY) || scrollable.test(style.overflowX)
        );
      });
    refresh();
  }
  collect();
  let changes: MutationObserver | undefined;
  if (background) {
    changes = new MutationObserver((records) => {
      if (records.some((record) => record.type === "childList")) collect();
      else refresh();
    });
    changes.observe(background, {
      childList: true,
      characterData: true,
      subtree: true,
    });
    background.addEventListener("scroll", refresh, true);
  }
  return () => {
    changes?.disconnect();
    background?.removeEventListener("scroll", refresh, true);
    for (const area of covered) area.removeAttribute(attribute);
  };
}
