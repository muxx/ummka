import "../../src/appearance/base.css";
import { applyPalette, resolvePalette } from "../../src/appearance/palette";
import { searchHighlightName } from "../../src/channels/search-post-highlight";
import "../../src/channels/search.css";

export function checkPaletteSurfaces() {
  const sample = document.createElement("section");
  const link = document.createElement("a");
  link.href = "#palette-check";
  const input = document.createElement("input");
  const swatch = document.createElement("span");
  const result = document.createElement("div");
  result.className = "search-result-card";
  const mark = document.createElement("mark");
  mark.textContent = "Matched excerpt";
  result.append(mark);
  const post = document.createElement("p");
  post.textContent = "Matched post";
  sample.append(link, input, swatch, result, post);
  const registry = CSS.highlights;
  const previous = registry?.get(searchHighlightName);
  if (registry && typeof Highlight !== "undefined") {
    const range = document.createRange();
    range.selectNodeContents(post);
    registry.set(searchHighlightName, new Highlight(range));
  }
  document.body.append(sample);
  try {
    for (const mode of ["light", "dark"] as const) {
      const colors = resolvePalette(mode);
      applyPalette(sample, mode, colors);
      swatch.style.backgroundColor = colors["search-match"];
      swatch.style.color = colors.text;
      const expected = getComputedStyle(swatch);
      const searchStyles = [getComputedStyle(mark)];
      if (registry?.has(searchHighlightName))
        searchStyles.push(
          getComputedStyle(post, `::highlight(${searchHighlightName})`),
        );
      for (const paint of searchStyles) {
        if (
          paint.backgroundColor !== expected.backgroundColor ||
          paint.color !== expected.color
        )
          throw Error(
            `palette-search-match-${mode}: ${paint.backgroundColor} / ${paint.color}`,
          );
      }
      if (
        CSS.supports("-webkit-font-smoothing", "antialiased") &&
        getComputedStyle(link).getPropertyValue("-webkit-font-smoothing") !==
          "antialiased"
      )
        throw Error("palette-font-rendering");
      for (const [surface, linkRole, focusRole] of [
        ["message", "message-link", "focus"],
        ["selected-row", "link", "text"],
        ["navigation", "on-navigation", "on-navigation"],
        ["selected-navigation", "on-selected", "on-selected"],
        ["topbar", "on-topbar", "on-topbar"],
      ] as const) {
        sample.dataset.surface = surface;
        swatch.style.color = colors[linkRole];
        if (
          getComputedStyle(link).color !== getComputedStyle(swatch).color ||
          !getComputedStyle(link).textDecorationLine.includes("underline")
        )
          throw Error(`palette-inline-link-${surface}`);
        input.focus();
        // The hidden native fixture retains the active element but has no OS keyboard focus.
        if (
          input !== document.activeElement ||
          getComputedStyle(input)
            .getPropertyValue("--keyboard-focus")
            .trim() !== colors[focusRole]
        ) {
          throw Error(`palette-focus-color-${surface}`);
        }
      }
    }
  } finally {
    if (previous) registry.set(searchHighlightName, previous);
    else registry?.delete(searchHighlightName);
    sample.remove();
  }
}
