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

// A tooltip can cross a pane boundary. Test the scrollbar edge, not just
// the tooltip's source, and keep the tooltip's own scroll area untouched.
export function coverTooltipScrollbars(content: HTMLElement) {
  const document = content.ownerDocument;
  if (!document.documentElement.hasAttribute("data-overlay-scrollbars")) return;
  const tip = content.getBoundingClientRect();
  const host = content.closest("dialog") ?? document.body;
  const covered: Element[] = [];
  function inspect(area: Element) {
    if (area === content || !area.clientHeight) return;
    const vertical = area.scrollHeight > area.clientHeight;
    const horizontal = area.scrollWidth > area.clientWidth;
    if (!vertical && !horizontal) return;
    const box = area.getBoundingClientRect();
    if (
      box.left >= tip.right ||
      box.right <= tip.left ||
      box.top >= tip.bottom ||
      box.bottom <= tip.top
    )
      return;
    // The thin GTK thumb is inset from the edge of its scrollport.
    const inset = 6 * (area.currentCSSZoom ?? 1);
    const style = getComputedStyle(area);
    const edge =
      style.direction === "rtl"
        ? box.left + inset >= tip.left
        : box.right - inset <= tip.right;
    if (
      (vertical && edge && /^(auto|scroll)$/.test(style.overflowY)) ||
      (horizontal &&
        box.bottom - inset <= tip.bottom &&
        /^(auto|scroll)$/.test(style.overflowX))
    )
      covered.push(area);
  }
  inspect(host);
  host.querySelectorAll("*").forEach(inspect);
  for (const area of covered) area.setAttribute("data-behind-tooltip", "");
  return () => {
    for (const area of covered) area.removeAttribute("data-behind-tooltip");
  };
}
