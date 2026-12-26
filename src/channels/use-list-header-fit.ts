import { useLayoutEffect, useRef } from "react";
import type { EntryLanguage } from "../entry/language.ts";

export function useListHeaderFit<T extends HTMLElement>(
  displayed: boolean,
  language: EntryLanguage,
  onFit?: (fit: "full" | "compact" | "below") => void,
) {
  const indicator = useRef<T>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Translation can change both strings at fixed header and action widths.
  useLayoutEffect(() => {
    const node = indicator.current;
    const row = node?.parentElement;
    const header = row?.closest("header") ?? row;
    if (!node || !row || !header || !displayed) return;
    const labels = row.querySelector(
      ".context-panel-header__labels, .collection-heading, .panel-heading, .search-drawer-heading, .thread-heading, .collection-channel-menu",
    );
    const measure = () => {
      if (onFit) node.dataset.measure = "full";
      else node.removeAttribute("data-narrow");
      const title =
        labels?.querySelector(".conversation-heading-title > bdi") ??
        row.querySelector("h2 > span") ??
        row.querySelector("h1, h2");
      const subtitle =
        labels?.querySelector(
          ".thread-heading-context > button, .conversation-topic > bdi",
        ) ??
        labels?.querySelector(
          "p, .panel-heading__detail, .conversation-heading-description",
        );
      const narrow =
        header.offsetWidth <= 400 ||
        node.scrollWidth > node.clientWidth ||
        (subtitle && subtitle.scrollWidth > subtitle.clientWidth) ||
        (title &&
          (title.scrollWidth > title.clientWidth ||
            title.clientHeight >
              Math.ceil(
                Number.parseFloat(getComputedStyle(title).lineHeight),
              )));
      if (!onFit) {
        if (narrow) node.setAttribute("data-narrow", "");
        return;
      }
      let below = false;
      if (narrow && title) {
        node.dataset.measure = "compact";
        const width = title.clientWidth;
        // A thread title stretches to fill its slot. Only actual clipping
        // of the title or channel name requires a separate row.
        const clipped =
          title.scrollWidth > width ||
          (subtitle && subtitle.scrollWidth > subtitle.clientWidth);
        // An intrinsic title can spill out of its flex allocation without
        // changing its own width, leaving the channel menu over the action.
        const titleBox = title.getBoundingClientRect();
        const space = labels?.getBoundingClientRect();
        const overlap =
          space && (titleBox.right > space.right || titleBox.left < space.left);
        node.dataset.measure = "empty";
        below =
          !!overlap ||
          (labels?.matches(".thread-heading")
            ? !!clipped
            : title.clientWidth > width);
      }
      delete node.dataset.measure;
      onFit(below ? "below" : narrow ? "compact" : "full");
    };
    const observer =
      typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    if (observer) {
      measure();
      observer.observe(header);
      if (row !== header) observer.observe(row);
      if (labels) observer.observe(labels);
      // Expand can appear without resizing the pane.
      const actions = row.querySelector(
        ".pane-header-actions, .collection-header__back",
      );
      if (actions) observer.observe(actions);
    } else if (onFit) {
      measure();
      window.addEventListener("resize", measure);
    } else node.setAttribute("data-narrow", "");
    // A rename can change text overflow without resizing either box.
    const names = labels && observer ? new MutationObserver(measure) : null;
    if (labels)
      names?.observe(labels, {
        childList: true,
        characterData: true,
        subtree: true,
      });
    return () => {
      window.removeEventListener("resize", measure);
      observer?.disconnect();
      names?.disconnect();
    };
  }, [displayed, language, onFit]);
  return indicator;
}
