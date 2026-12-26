import { type Ref, useLayoutEffect, useRef, useState } from "react";
import type { EntryLanguage } from "../entry/language.ts";
import { collectionCopy } from "./collection-copy.ts";
import { PanelState } from "./PanelState.tsx";
import { useDelayedVisibility } from "./use-delayed-visibility.ts";
import "./list-loading.css";

export function ListLoading({
  message,
  active = true,
  ref,
}: {
  message: string;
  active?: boolean;
  ref?: Ref<HTMLDivElement>;
}) {
  const visible = useDelayedVisibility(active);
  // Keep the focus target and live region mounted before the caption appears.
  return (
    <PanelState
      ref={ref}
      className="list-loading"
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

export function ListRefresh({
  active,
  language,
}: {
  active: boolean;
  language: EntryLanguage;
}) {
  const visible = useDelayedVisibility(active, 5_000);
  const [fading, setFading] = useState(false);
  const displayed = visible || fading;
  const indicator = useRef<HTMLSpanElement>(null);
  const text = collectionCopy[language];
  // biome-ignore lint/correctness/useExhaustiveDependencies: Translation can change both strings at fixed header and action widths.
  useLayoutEffect(() => {
    const node = indicator.current;
    const row = node?.parentElement;
    const header = row?.closest("header") ?? row;
    if (!node || !row || !header || !displayed) return;
    // The header's existing container queries describe the entire workspace.
    const measure = () => {
      node.removeAttribute("data-narrow");
      const title =
        row.querySelector("h2 > span") ?? row.querySelector("h1, h2");
      const subtitle = row.querySelector(".context-panel-header__subtitle");
      if (
        header.offsetWidth <= 400 ||
        (subtitle && subtitle.scrollWidth > subtitle.clientWidth) ||
        (title &&
          (title.scrollWidth > title.clientWidth ||
            title.clientHeight >
              Math.ceil(Number.parseFloat(getComputedStyle(title).lineHeight))))
      )
        node.setAttribute("data-narrow", "");
    };
    const observer =
      typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    if (observer) {
      measure();
      observer.observe(header);
      if (row !== header) observer.observe(row);
      // Expand can appear without resizing the pane.
      const actions = row.querySelector(
        ".pane-header-actions, .collection-header__back",
      );
      if (actions) observer.observe(actions);
    } else node.setAttribute("data-narrow", "");
    // A rename can change text overflow without resizing either box.
    const labels = row.querySelector(".context-panel-header__labels");
    const names = labels && observer ? new MutationObserver(measure) : null;
    if (labels)
      names?.observe(labels, {
        childList: true,
        characterData: true,
        subtree: true,
      });
    return () => {
      observer?.disconnect();
      names?.disconnect();
    };
  }, [displayed, language]);
  useLayoutEffect(() => {
    if (visible && indicator.current)
      return fadeProgress(indicator.current, setFading);
  }, [visible]);

  return (
    <>
      <span className="list-announcement" role="status">
        {visible && text.updatingList}
      </span>
      <span
        ref={indicator}
        className="list-refresh"
        aria-hidden="true"
        data-visible={visible || undefined}
        data-fading={fading || undefined}
      >
        <span className="list-refresh__label">{text.updating}</span>
      </span>
    </>
  );
}
