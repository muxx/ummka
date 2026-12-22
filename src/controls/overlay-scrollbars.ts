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
