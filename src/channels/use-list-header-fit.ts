import { useLayoutEffect, useRef } from "react";
import type { EntryLanguage } from "../entry/language.ts";

export function useListHeaderFit<T extends HTMLElement>(
  displayed: boolean,
  language: EntryLanguage,
) {
  const indicator = useRef<T>(null);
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
        node.scrollWidth > node.clientWidth ||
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
  return indicator;
}
