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
  onCovered,
  collapse,
}: {
  children: ReactNode;
  surface: "conversation" | "thread" | "details";
  screen: boolean;
  interactionLock: ReturnType<typeof useUpdateInteractionLock>;
  onCovered: (areas: readonly HTMLElement[]) => void;
  collapse: () => void;
}) {
  const layer = useRef<HTMLDivElement>(null);
  const leave = useEffectEvent(collapse);
  useLayoutEffect(() => {
    const cover = layer.current;
    const frame = cover?.closest(".channels-frame");
    const panes = frame?.querySelector<HTMLElement>(".channels-panes");
    const top = frame?.querySelector<HTMLElement>(".channels-bar");
    if (!cover || !panes || !top || screen || interactionLock.inert) return;
    const selector = {
      conversation: ".channels-conversation-body",
      thread: ".channels-thread",
      details: ":scope > aside:not([hidden])",
    }[surface];
    let base: HTMLElement | null = null;
    let composer: HTMLElement | null = null;
    let headingRow: HTMLElement | null = null;
    const channelHead =
      surface === "thread"
        ? frame?.querySelector<HTMLElement>(
            ".channels-conversation > .channels-pane-head",
          )
        : null;
    const channelBody = channelHead?.parentElement?.querySelector<HTMLElement>(
      ".channels-conversation-body",
    );
    const initialMinHeight = channelHead?.style.minBlockSize ?? "";
    const covered = new Map<HTMLElement, string | null>();
    function updateCovered(nodes: Set<HTMLElement>) {
      let changed = false;
      for (const [node, aria] of covered) {
        if (nodes.has(node)) continue;
        node.inert = false;
        if (aria === null) node.removeAttribute("aria-hidden");
        else node.setAttribute("aria-hidden", aria);
        covered.delete(node);
        changed = true;
      }
      for (const node of nodes) {
        if (node.inert) continue;
        covered.set(node, node.getAttribute("aria-hidden"));
        node.inert = true;
        node.setAttribute("aria-hidden", "true");
        changed = true;
      }
      if (changed) onCovered([...covered.keys()]);
    }
    function place() {
      if (!cover || !base) return;
      const rect = base.getBoundingClientRect();
      const width = surface === "thread" || rect.width < 900 ? rect.width : 420;
      const bottom = composer?.getBoundingClientRect().top ?? rect.bottom;
      // Always decide from the uncapped header at the normal drawer width.
      // Measuring the already-short layout can flip the decision on resize.
      cover.removeAttribute("data-short");
      cover.style.removeProperty("--search-heading-height");
      cover.style.width = width + "px";
      const header = headingRow?.parentElement;
      if (channelHead) channelHead.style.minBlockSize = initialMinHeight;
      const naturalChannelHeight =
        channelHead?.getBoundingClientRect().height ?? 0;
      // When the draft leaves less than a touch target below the heading,
      // use the reading pane's full height until the editor fits again.
      const readingPane =
        base.closest<HTMLElement>(".channels-conversation") ?? base;
      const available = Math.min(rect.bottom, bottom) - rect.top;
      const heading = Math.max(
        naturalChannelHeight,
        header?.getBoundingClientRect().height ?? 0,
      );
      const short = readingPane.clientHeight > 0 && available < heading + 44;
      if (
        !short &&
        channelHead &&
        channelBody &&
        heading > naturalChannelHeight
      ) {
        // The channel editor stays live beside the drawer. Only borrow space
        // from its timeline and leave at least one target visible there.
        const spare = Math.max(0, channelBody.clientHeight - 44);
        channelHead.style.minBlockSize =
          Math.min(heading, naturalChannelHeight + spare) + "px";
      }
      if (!short && naturalChannelHeight)
        cover.style.setProperty("--search-heading-height", heading + "px");
      const area = short ? readingPane.getBoundingClientRect() : rect;
      // Preserve the channel header if there is room below it for a header
      // action and a result. Cover the whole editor when it must be covered.
      const keepChannelHeader =
        short && readingPane !== base && area.bottom - rect.top >= 2 * 44;
      const topEdge = keepChannelHeader ? rect.top : area.top;
      const panelWidth = short ? rect.width : width;
      const height = Math.max(0, short ? area.bottom - topEdge : available);
      cover.style.inset = `${topEdge}px auto auto ${rect.right - panelWidth}px`;
      cover.style.width = panelWidth + "px";
      cover.style.height = height + "px";
      cover.toggleAttribute("data-short", short);
      const nodes = new Set<HTMLElement>();
      if (panelWidth === rect.width) {
        if (keepChannelHeader) {
          for (
            let node: Element | null = base;
            node;
            node = node.nextElementSibling
          ) {
            if (node instanceof HTMLElement) nodes.add(node);
          }
        } else if (short) nodes.add(readingPane);
        else if (!composer) nodes.add(base);
        else {
          // Keep the reply editor and its ancestors interactive.
          let branch: HTMLElement = composer;
          while (branch !== base && branch.parentElement) {
            for (const sibling of branch.parentElement.children) {
              if (sibling instanceof HTMLElement && sibling !== branch)
                nodes.add(sibling);
            }
            branch = branch.parentElement;
          }
        }
      }
      updateCovered(nodes);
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
    // Matching the headings can resize another observed box. Apply both
    // measurements together after the current resize notification finishes.
    let pendingFrame: number | null = null;
    const observer = new ResizeObserver(() => {
      if (pendingFrame === null)
        pendingFrame = requestAnimationFrame(() => {
          pendingFrame = null;
          place();
        });
    });
    const mounting = new MutationObserver(bind);
    function bind() {
      const current = panes?.querySelector<HTMLElement>(selector) ?? null;
      const editor =
        surface === "thread"
          ? (current?.querySelector<HTMLElement>(
              ".thread-composer-frame, .thread-window > .draft-wrap",
            ) ?? null)
          : null;
      const row =
        cover?.querySelector<HTMLElement>(".search-drawer-heading-row") ?? null;
      if (current === base && editor === composer && row === headingRow) {
        if (composer) place();
        return;
      }
      updateCovered(new Set());
      observer.disconnect();
      mounting.disconnect();
      if (panes) {
        observer.observe(panes);
        mounting.observe(panes, { childList: true });
      }
      if (cover) mounting.observe(cover, { childList: true });
      if (top) observer.observe(top);
      headingRow = row;
      if (headingRow) observer.observe(headingRow);
      else if (channelHead) channelHead.style.minBlockSize = initialMinHeight;
      composer = editor;
      if (composer) observer.observe(composer);
      if (channelHead) observer.observe(channelHead);
      if (channelBody) observer.observe(channelBody);
      base?.removeAttribute("data-behind-search");
      base = current;
      if (base) {
        base.setAttribute("data-behind-search", "");
        observer.observe(base);
        if (surface === "thread")
          mounting.observe(base, { childList: true, subtree: true });
      }
      place();
    }
    mounting.observe(panes, { childList: true });
    bind();
    window.addEventListener("resize", place);
    panes.addEventListener("pointerdown", outside, true);
    panes.addEventListener("focusin", outside);
    return () => {
      base?.removeAttribute("data-behind-search");
      mounting.disconnect();
      observer.disconnect();
      if (pendingFrame !== null) cancelAnimationFrame(pendingFrame);
      if (channelHead) channelHead.style.minBlockSize = initialMinHeight;
      cover.removeAttribute("data-short");
      cover.style.removeProperty("inset");
      cover.style.removeProperty("width");
      cover.style.removeProperty("height");
      window.removeEventListener("resize", place);
      panes.removeEventListener("pointerdown", outside, true);
      panes.removeEventListener("focusin", outside);
      updateCovered(new Set());
      cover.style.removeProperty("--search-heading-height");
    };
  }, [surface, screen, interactionLock.inert, onCovered]);
  useLayoutEffect(() => {
    if (!isAndroid || !screen || interactionLock.inert) return;
    queueMicrotask(syncAndroidSystemBars);
    return () => queueMicrotask(syncAndroidSystemBars);
  }, [screen, interactionLock.inert]);
  return (
    <div
      className="search-drawer-layer"
      data-layout={screen ? "screen" : "anchored"}
      data-surface={surface}
      ref={layer}
      {...interactionLock}
      hidden={interactionLock.inert}
    >
      <SearchDrawerScreen value={screen}>{children}</SearchDrawerScreen>
    </div>
  );
}
