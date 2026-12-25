import { useLayoutEffect, useRef, useState } from "react";
import type { EntryLanguage } from "../entry/language.ts";
import { collectionCopy } from "./collection-copy.ts";
import { PanelState } from "./PanelState.tsx";
import { useDelayedVisibility } from "./use-delayed-visibility.ts";
import "./collection-loading.css";

export type CollectionKind = "all" | "pins" | "mentions" | "reactions";

export function CollectionLoading({
  kind,
  language,
}: {
  kind: CollectionKind;
  language: EntryLanguage;
}) {
  const text = collectionCopy[language];
  const visible = useDelayedVisibility(true);
  const message = {
    all: text.loadingSaved,
    pins: text.loading,
    mentions: text.loadingMentions,
    reactions: text.loadingReactions,
  }[kind];
  // CollectionScroll tracks the pending state even before the caption appears.
  return (
    <PanelState
      variant="pending"
      quiet={!visible}
      role="status"
      message={visible ? message : ""}
    />
  );
}

// A reversed CSS transition shortens the fade when a request finishes mid-entry.
function fadeProgress(node: HTMLElement, setFading: (value: boolean) => void) {
  const motion = window.matchMedia?.("(prefers-reduced-motion: no-preference)");
  if (!motion || !node.animate) return;

  let fade = motion.matches
    ? node.animate({ opacity: [0, 1] }, { duration: 240, fill: "both" })
    : undefined;
  const stop = () => {
    motion.removeEventListener?.("change", stop);
    fade?.cancel();
    fade = undefined;
    setFading(false);
  };
  if (fade) motion.addEventListener?.("change", stop);
  return () => {
    const opacity = fade
      ? (fade.effect?.getComputedTiming?.().progress ?? 0)
      : 1;
    stop();
    if (!node.isConnected || !motion.matches || !opacity) return;
    setFading(true);
    fade = node.animate(
      { opacity: [opacity, 0] },
      { duration: 160, fill: "backwards" },
    );
    motion.addEventListener?.("change", stop);
    fade.onfinish = stop;
  };
}

export function CollectionRefresh({
  status,
  language,
}: {
  status: string;
  language: EntryLanguage;
}) {
  const visible = useDelayedVisibility(status === "refreshing", 5_000);
  const [fading, setFading] = useState(false);
  const displayed = visible || fading;
  const indicator = useRef<HTMLSpanElement>(null);
  const text = collectionCopy[language];
  // biome-ignore lint/correctness/useExhaustiveDependencies: Translation can change both strings at fixed header and action widths.
  useLayoutEffect(() => {
    const node = indicator.current;
    const header = node?.parentElement;
    if (!node || !header || !displayed) return;
    // The header's existing container queries describe the entire workspace.
    const measure = () => {
      node.removeAttribute("data-narrow");
      const title =
        header.querySelector("h2 > span") ?? header.querySelector("h2");
      if (
        header.offsetWidth <= 400 ||
        (title && title.scrollWidth > title.clientWidth)
      )
        node.setAttribute("data-narrow", "");
    };
    const observer =
      typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    if (observer) {
      measure();
      observer.observe(header);
      // Expand can appear without resizing the pane.
      const actions = header.querySelector(
        ".pane-header-actions, .collection-header__back",
      );
      if (actions) observer.observe(actions);
    } else node.setAttribute("data-narrow", "");
    return () => observer?.disconnect();
  }, [displayed, language]);
  useLayoutEffect(() => {
    if (visible && indicator.current)
      return fadeProgress(indicator.current, setFading);
  }, [visible]);

  return (
    <>
      <span className="collection-announcement" role="status">
        {visible && text.updatingList}
      </span>
      <span
        ref={indicator}
        className="collection-refresh"
        aria-hidden="true"
        data-visible={visible || undefined}
        data-fading={fading || undefined}
      >
        <span className="collection-refresh__label">{text.updating}</span>
      </span>
    </>
  );
}
