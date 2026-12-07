import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { waitFor, within } from "@testing-library/dom";
import { applyPalette, resolvePalette } from "../../src/appearance/palette.ts";
import appConfig from "../../src-tauri/tauri.conf.json" with { type: "json" };
import { fixtureStep } from "./fixture-step.ts";

import type { FullscreenPointer } from "./macos-fullscreen.ts";

type ChromeMode = "windowed" | "fullscreen" | "fullscreenControls";

export async function checkFullscreenChrome(
  host: HTMLElement,
  pane: HTMLElement,
  readingOffset: () => number,
  pointer: FullscreenPointer,
) {
  const window = getCurrentWindow();
  const search = within(host).getByRole("button", { name: "Search" });
  const field = search.closest<HTMLElement>(".channels-search-field");
  if (!field) throw Error("Missing the toolbar search field");
  const mark = host.querySelector<HTMLImageElement>(
    ".channels-fullscreen-brand",
  );
  const row = host.querySelector(".sidebar-conversation-row");
  if (!mark || !row)
    throw Error("Missing the fullscreen lockup or a channel row");
  const html = document.documentElement;
  const style = html.getAttribute("style");
  const appearance = html.dataset.appearance;
  const offset = readingOffset();
  const compactWidth = 680;
  const snapshot = () =>
    invoke<{ mode: ChromeMode; revision: number }>(
      "read_desktop_window_chrome",
    );
  const searchBox = () => JSON.stringify(field.getBoundingClientRect());
  const visual = (expected: ChromeMode, width?: number, scrollTop?: number) =>
    waitFor(
      async () => {
        const state = await snapshot();
        const opacity = getComputedStyle(mark).opacity;
        const visible = expected === "fullscreen";
        if (
          (width !== undefined && innerWidth !== width) ||
          document.visibilityState !== "visible" ||
          !document.hasFocus() ||
          state.mode !== expected ||
          opacity !== (visible ? "1" : "0") ||
          (await window.isFullscreen()) !== (expected !== "windowed")
        )
          throw Error(
            `Expected ${expected}${width ? ` at ${width}px` : ""}, got ${state.mode} at ${innerWidth}px, lockup opacity=${opacity}, page=${document.visibilityState}, focused=${document.hasFocus()}, search=${document.activeElement === search}`,
          );
        if (getComputedStyle(row).minHeight !== "29px")
          throw Error(
            `The desktop channel row changed height at ${innerWidth}px`,
          );
        if (width === compactWidth && field.getBoundingClientRect().left !== 88)
          throw Error(
            `Compact Search starts at ${field.getBoundingClientRect().left}px; expected 88px for macOS controls`,
          );
        if (visible) {
          await mark.decode();
          const box = mark.getBoundingClientRect();
          const bar = mark.parentElement?.getBoundingClientRect();
          const css = getComputedStyle(mark);
          if (
            !bar ||
            box.width !== 74 ||
            box.height !== 22 ||
            box.x - bar.x !== 15 ||
            box.y - bar.y !== 7 ||
            css.pointerEvents !== "none" ||
            css.visibility !== "visible" ||
            css.transitionDelay !== "0.24s" ||
            mark.alt !== ""
          )
            throw Error("The fullscreen lockup did not paint at 74 × 22");
        }
        if (scrollTop !== undefined && Math.abs(pane.scrollTop - scrollTop) > 1)
          throw Error(
            `Fullscreen exit changed the windowed scroll position at ${innerWidth}px (${scrollTop} → ${pane.scrollTop})`,
          );
        if (
          document.activeElement !== search ||
          Math.abs(readingOffset() - offset) > 1
        )
          throw Error(
            `Fullscreen changed Search focus or the reading line (${offset} → ${readingOffset()})`,
          );
        return state.revision;
      },
      { container: host, timeout: 8500, onTimeout: (error) => error },
    );
  let claimed = false;
  try {
    await pointer("fullscreen-pointer-start");
    claimed = true;
    search.focus({ preventScroll: true });
    // AppKit constrains the ordinary startup frame to the display's work area.
    const initialWidth = Math.min(
      appConfig.app.windows[0].width,
      screen.availWidth,
    );
    let revision = await visual("windowed", initialWidth);
    for (const theme of ["light", "dark"] as const) {
      applyPalette(html, theme, resolvePalette(theme));
      const expectedWidth = theme === "dark" ? compactWidth : undefined;
      if (expectedWidth) {
        await fixtureStep("fullscreen-compact-window", async () => {
          // A real resize updates AppKit's saved frame after leaving a zoomed Space.
          await pointer("fullscreen-pointer-compact");
          revision = await visual("windowed", expectedWidth);
        });
      }
      const originalScroll = pane.scrollTop;
      const originalWidth = innerWidth;
      const transition = async (
        label: string,
        mode: ChromeMode,
        action: () => Promise<void>,
      ) => {
        await fixtureStep(`fullscreen-${label}-${theme}`, async () => {
          await action();
          const next = await visual(
            mode,
            mode === "windowed" ? originalWidth : undefined,
            mode === "windowed" ? originalScroll : undefined,
          );
          if (next <= revision) throw Error(`AppKit did not publish ${mode}`);
          revision = next;
        });
      };
      await transition("enter", "fullscreen", async () => {
        await window.setFullscreen(true);
        await waitFor(
          async () => {
            const state = await snapshot();
            if (
              state.mode === "windowed" ||
              state.revision <= revision ||
              !(await window.isFullscreen())
            )
              throw Error("AppKit did not finish entering fullscreen");
          },
          { container: host, timeout: 8500, onTimeout: (error) => error },
        );
        await pointer("fullscreen-pointer-park");
      });
      const layout = searchBox();
      const fullscreenScroll = pane.scrollTop;
      await transition("reveal", "fullscreenControls", () =>
        pointer("fullscreen-pointer-reveal"),
      );
      if (searchBox() !== layout || pane.scrollTop !== fullscreenScroll)
        throw Error("System buttons moved Search or changed scroll");
      await transition("hide", "fullscreen", () =>
        pointer("fullscreen-pointer-hide"),
      );
      if (searchBox() !== layout || pane.scrollTop !== fullscreenScroll)
        throw Error("Hiding the system buttons moved Search or changed scroll");
      await transition("exit", "windowed", () => window.setFullscreen(false));
    }
  } finally {
    try {
      if (await window.isFullscreen()) await window.setFullscreen(false);
    } finally {
      if (style === null) html.removeAttribute("style");
      else html.setAttribute("style", style);
      if (appearance === undefined) delete html.dataset.appearance;
      else html.dataset.appearance = appearance;
      if (claimed) await pointer("fullscreen-pointer-restore");
    }
  }
}
