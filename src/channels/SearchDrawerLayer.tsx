import { type ReactNode, useEffectEvent, useLayoutEffect, useRef } from "react";

import { syncAndroidSystemBars } from "../appearance/android-system-bars.ts";
import { isAndroid } from "../build-platform.ts";
import type { useUpdateInteractionLock } from "../updates/AppUpdates.tsx";
import { SearchDrawerScreen } from "./search-layout.ts";

// Follow the actual reading surface, including sidebar resizing, the thread
// resizer and a composer that grows as its draft wraps.
export function SearchDrawerLayer({
  children,
  thread,
  screen,
  interactionLock,
  collapse,
}: {
  children: ReactNode;
  thread: boolean;
  screen: boolean;
  interactionLock: ReturnType<typeof useUpdateInteractionLock>;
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
    let covered: {
      node: HTMLElement;
      previousAriaHidden: string | null;
    } | null = null;
    function uncover() {
      if (!covered) return;
      const { node, previousAriaHidden } = covered;
      node.inert = false;
      if (previousAriaHidden === null) node.removeAttribute("aria-hidden");
      else node.setAttribute("aria-hidden", previousAriaHidden);
      covered = null;
    }
    function place() {
      if (!cover || !panes || !top || !base) return;
      const rect = base.getBoundingClientRect();
      const width = screen
        ? window.innerWidth
        : side || rect.width < 900
          ? rect.width
          : 420;
      cover.style.inset = screen
        ? "0"
        : `${rect.top}px auto auto ${rect.right - width}px`;
      cover.style.width = screen ? "auto" : width + "px";
      cover.style.height = screen ? "auto" : rect.height + "px";
      if (screen || width !== rect.width) uncover();
      else if (!base.inert) {
        covered = {
          node: base,
          previousAriaHidden: base.getAttribute("aria-hidden"),
        };
        base.inert = true;
        base.setAttribute("aria-hidden", "true");
      }
    }
    function outside(e: Event) {
      // Route restoration also focuses non-interactive headings in the feed.
      // Let the user's next tab stop or pointer press fold the results.
      if (
        e instanceof FocusEvent &&
        e.target instanceof HTMLElement &&
        e.target.tabIndex < 0 &&
        !e.target.isContentEditable &&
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
    };
  }, [thread, screen]);
  useLayoutEffect(() => {
    if (!isAndroid || !screen || interactionLock.inert) return;
    queueMicrotask(syncAndroidSystemBars);
    return () => queueMicrotask(syncAndroidSystemBars);
  }, [screen, interactionLock.inert]);
  return (
    <div
      className="search-drawer-layer"
      data-layout={screen ? "screen" : "anchored"}
      ref={layer}
      {...interactionLock}
      hidden={screen && interactionLock.inert}
    >
      <SearchDrawerScreen value={screen}>{children}</SearchDrawerScreen>
    </div>
  );
}
