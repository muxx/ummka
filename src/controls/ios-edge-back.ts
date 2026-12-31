import { openDialog, watchDialogs } from "./open-dialog.ts";

// WKWebView's history is not the workspace history. Follow one finger at
// the edge of this window without taking over scrolling in the rest of it.
export function observeIosEdgeBack(view: Window, signal: AbortSignal) {
  let drag: AbortController | undefined;
  let track: ((event: TouchEvent) => void) | undefined;
  const cancel = () => drag?.abort();
  signal.addEventListener("abort", cancel, { once: true });
  const doc = view.document;
  const root = doc.documentElement;
  function start(event: TouchEvent) {
    cancel();
    if (event.touches.length !== 1) return;
    const { clientX: startX, clientY: startY, identifier } = event.touches[0];
    if (
      startX > 20 ||
      !root.hasAttribute("data-ios-back") ||
      (view.visualViewport && view.visualViewport.scale !== 1) ||
      doc.getSelection()?.isCollapsed === false ||
      !(event.target instanceof Element) ||
      event.target.closest(
        "input, textarea, select, [contenteditable=true], video, [role=slider]",
      )
    )
      return;
    for (
      let node: Element | null = event.target;
      node && node !== root;
      node = node.parentElement
    ) {
      if (
        node.scrollWidth > node.clientWidth + 1 &&
        /^(auto|scroll)$/.test(getComputedStyle(node).overflowX)
      )
        return;
    }
    const origin = event.target;
    const dialog = openDialog();
    const currentRoute = () =>
      doc.querySelector(".channels-panes")?.getAttribute("data-mobile-route");
    const route = currentRoute();
    const action = root.dataset.iosBack;
    const stillCurrent = () =>
      action === root.dataset.iosBack &&
      route === currentRoute() &&
      dialog === openDialog() &&
      doc.getSelection()?.isCollapsed !== false;
    const controller = new AbortController();
    drag = controller;
    const stopWatching = watchDialogs(() => {
      if (!stillCurrent()) cancel();
    });
    const options = { capture: true, signal: controller.signal };
    let mark: HTMLElement | undefined;
    let peak = 0;
    let headingX = startX;
    let headingY = startY;
    const started = event.timeStamp;
    const samples: { x: number; time: number }[] = [];
    function move(e: TouchEvent) {
      const touch = e.touches[0];
      if (
        e.touches.length !== 1 ||
        touch.identifier !== identifier ||
        !e.cancelable ||
        !stillCurrent()
      )
        return cancel();
      const dx = touch.clientX - startX;
      const dy = Math.abs(touch.clientY - startY);
      if (!mark && Math.max(Math.abs(dx), dy) < 6) return;
      if (dx <= dy || dx < peak - 16) return cancel();
      // A long initial pull must not mask a later turn into a scroll.
      const across = Math.abs(touch.clientX - headingX);
      const down = Math.abs(touch.clientY - headingY);
      if (down >= 16 && down > across) return cancel();
      if (across >= 8 && across >= down) {
        headingX = touch.clientX;
        headingY = touch.clientY;
      }
      if (!mark) {
        if (e.timeStamp - started > 300) return cancel();
        // pointerup precedes touchend. Stop competing gestures at takeover.
        origin.dispatchEvent(new Event("ummka-edge-drag", { bubbles: true }));
        mark = doc.createElement("div");
        mark.className = "ios-edge-back";
        if (!dialog && action === "list") mark.dataset.list = "";
        mark.setAttribute("aria-hidden", "true");
        mark.popover = "manual";
        doc.body.append(mark);
        mark.showPopover?.();
      }
      e.preventDefault();
      while (samples.length && e.timeStamp - samples[0].time > 80)
        samples.shift();
      samples.push({ x: touch.clientX, time: e.timeStamp });
      peak = Math.max(dx, peak);
      mark.style.top = `${Math.max(30, Math.min(view.innerHeight - 30, startY))}px`;
      mark.style.left = `${8 + (Math.min(1, dx / 72) - 1) * 56}px`;
      mark.toggleAttribute("data-armed", dx >= 72);
    }
    function finish(e: TouchEvent) {
      const last = e.changedTouches[0];
      const dx = last.clientX - startX;
      const recent = samples.find((point) => e.timeStamp - point.time <= 80);
      const elapsed = recent ? e.timeStamp - recent.time : 0;
      const flick =
        recent && elapsed > 0 && last.clientX - recent.x >= elapsed * 0.5;
      const commit =
        mark &&
        last.identifier === identifier &&
        e.touches.length === 0 &&
        dx >= peak - 16 &&
        dx > Math.abs(last.clientY - startY) &&
        (dx >= 72 || (dx >= 32 && flick)) &&
        stillCurrent();
      cancel();
      if (commit) {
        e.preventDefault();
        view.dispatchEvent(new Event("ummka-edge-back"));
      }
    }
    controller.signal.addEventListener(
      "abort",
      () => {
        stopWatching();
        mark?.remove();
        track = undefined;
        drag = undefined;
      },
      { once: true },
    );
    track = move;
    view.addEventListener("touchend", finish, { ...options, passive: false });
    view.addEventListener("blur", cancel, { signal: controller.signal });
    for (const type of ["touchcancel", "resize", "pagehide"])
      view.addEventListener(type, cancel, options);
    doc.addEventListener("visibilitychange", cancel, options);
  }
  // WKWebView decides whether movement can be cancelled at first contact.
  // Register before touchstart, and only intercept an active edge drag.
  view.addEventListener("touchmove", (event) => track?.(event), {
    capture: true,
    passive: false,
    signal,
  });
  view.addEventListener("touchstart", start, {
    capture: true,
    passive: true,
    signal,
  });
}
