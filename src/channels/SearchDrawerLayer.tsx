import { type ReactNode, useEffectEvent, useLayoutEffect, useRef } from "react";

import { syncAndroidSystemBars } from "../appearance/android-system-bars.ts";
import { isAndroid } from "../build-platform.ts";
import type { useUpdateInteractionLock } from "../updates/AppUpdates.tsx";
import { SearchDrawerScreen } from "./search-layout.ts";

// Follow the actual reading surface, including sidebar resizing, the thread
// resizer and a composer that grows as its draft wraps.
export function SearchDrawerLayer({
  children,
  surface,
  screen,
  interactionLock,
  collapse,
}: {
  children: ReactNode;
  surface: "conversation" | "thread" | "details";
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
    if (!cover || !panes || !top || screen) return;
    const selector = {
      conversation: ".channels-conversation-body",
      thread: ".channels-thread",
      details: ":scope > aside:not([hidden])",
    }[surface];
    let base: HTMLElement | null = null;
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
      const width = surface === "thread" || rect.width < 900 ? rect.width : 420;
      cover.style.inset = `${rect.top}px auto auto ${rect.right - width}px`;
      cover.style.width = width + "px";
      cover.style.height = rect.height + "px";
      if (width !== rect.width) uncover();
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
    const observer = new ResizeObserver(place);
    function bind() {
      const current = panes?.querySelector<HTMLElement>(selector) ?? null;
      if (current === base) return;
      uncover();
      observer.disconnect();
      if (panes) observer.observe(panes);
      if (top) observer.observe(top);
      base = current;
      if (base) observer.observe(base);
      place();
    }
    bind();
    const mounting = new MutationObserver(bind);
    mounting.observe(panes, { childList: true });
    window.addEventListener("resize", place);
    panes.addEventListener("pointerdown", outside, true);
    panes.addEventListener("focusin", outside);
    return () => {
      mounting.disconnect();
      observer.disconnect();
      cover.style.removeProperty("inset");
      cover.style.removeProperty("width");
      cover.style.removeProperty("height");
      window.removeEventListener("resize", place);
      panes.removeEventListener("pointerdown", outside, true);
      panes.removeEventListener("focusin", outside);
      uncover();
    };
  }, [surface, screen]);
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
      hidden={interactionLock.inert}
    >
      <SearchDrawerScreen value={screen}>{children}</SearchDrawerScreen>
    </div>
  );
}
