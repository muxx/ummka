import { type ReactNode, useEffectEvent, useLayoutEffect, useRef } from "react";

import { syncAndroidSystemBars } from "../appearance/android-system-bars.ts";
import { isAndroid } from "../build-platform.ts";
import { fullScreenSearch } from "./search-layout.ts";

// Follow the actual reading surface, including sidebar resizing, the thread
// resizer and a composer that grows as its draft wraps.
export function SearchDrawerLayer({
  children,
  thread,
  collapse,
}: {
  children: ReactNode;
  thread: boolean;
  collapse: () => void;
}) {
  const layer = useRef<HTMLDivElement>(null);
  const leave = useEffectEvent(collapse);
  useLayoutEffect(() => {
    const cover = layer.current;
    const frame = cover?.closest(".channels-frame");
    const panes = frame?.querySelector<HTMLElement>(".channels-panes");
    const top = frame?.querySelector<HTMLElement>(".channels-bar");
    const feed = frame?.querySelector<HTMLElement>(
      ".channels-conversation-body",
    );
    const side =
      thread && panes?.querySelector<HTMLElement>(".channels-thread");
    const base = side || feed;
    if (!cover || !panes || !top || !base) return;
    const previous = new Map<HTMLElement, string | null>();
    function uncover() {
      for (const [region, hidden] of previous) {
        region.inert = false;
        if (hidden === null) region.removeAttribute("aria-hidden");
        else region.setAttribute("aria-hidden", hidden);
      }
      previous.clear();
    }
    function place() {
      if (!cover || !panes || !top || !base) return;
      const rect = base.getBoundingClientRect();
      const mobile = fullScreenSearch();
      const layout = mobile ? "screen" : "anchored";
      if (cover.dataset.layout !== layout) {
        cover.dataset.layout = layout;
        if (isAndroid) queueMicrotask(syncAndroidSystemBars);
      }
      const width = mobile
        ? window.innerWidth
        : side || rect.width < 900
          ? rect.width
          : 420;
      cover.style.inset = mobile
        ? "0"
        : `${rect.top}px auto auto ${rect.right - width}px`;
      cover.style.width = mobile ? "auto" : width + "px";
      cover.style.height = mobile ? "auto" : rect.height + "px";
      const regions = mobile
        ? [panes, top]
        : width === rect.width
          ? [base]
          : [];
      uncover();
      for (const region of regions) {
        if (region.inert) continue;
        previous.set(region, region.getAttribute("aria-hidden"));
        region.inert = true;
        region.setAttribute("aria-hidden", "true");
      }
    }
    function outside(e: Event) {
      if (
        e instanceof FocusEvent &&
        !(e.relatedTarget instanceof Node && cover?.contains(e.relatedTarget))
      )
        return;
      if (
        e.target instanceof Element &&
        panes?.contains(e.target) &&
        !document.querySelector("dialog[open]")
      )
        leave();
    }
    place();
    const observer = new ResizeObserver(place);
    for (const node of [base, panes, top]) observer.observe(node);
    window.addEventListener("resize", place);
    panes.addEventListener("pointerdown", outside, true);
    panes.addEventListener("focusin", outside);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
      panes.removeEventListener("pointerdown", outside, true);
      panes.removeEventListener("focusin", outside);
      uncover();
      if (isAndroid) queueMicrotask(syncAndroidSystemBars);
    };
  }, [thread]);
  return (
    <div className="search-drawer-layer" ref={layer}>
      {children}
    </div>
  );
}
