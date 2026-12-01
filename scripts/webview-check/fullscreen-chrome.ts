import { invoke } from "@tauri-apps/api/core";
import { LogicalSize } from "@tauri-apps/api/dpi";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { waitFor, within } from "@testing-library/dom";
import { applyPalette, resolvePalette } from "../../src/appearance/palette.ts";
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
  const html = document.documentElement;
  const style = html.getAttribute("style");
  const appearance = html.dataset.appearance;
  const offset = readingOffset();
  const windowedSize = new LogicalSize(innerWidth, innerHeight);
  const compactWidth = 680;
  let resized = false;
  const snapshot = () =>
    invoke<{ mode: ChromeMode; revision: number }>(
      "read_desktop_window_chrome",
    );
  const searchBox = () => JSON.stringify(search.getBoundingClientRect());
  const visual = (expected: ChromeMode, width?: number, scrollTop?: number) =>
    waitFor(
      async () => {
        const state = await snapshot();
        const mark = host.querySelector<HTMLImageElement>(
          ".channels-fullscreen-brand",
        );
        if (
          (width !== undefined && innerWidth !== width) ||
          document.visibilityState !== "visible" ||
          !document.hasFocus() ||
          state.mode !== expected ||
          Boolean(mark) !== (expected === "fullscreen") ||
          (await window.isFullscreen()) !== (expected !== "windowed")
        )
          throw Error(
            `Expected ${expected}${width ? ` at ${width}px` : ""}, got ${state.mode} at ${innerWidth}px, lockup=${Boolean(mark)}, page=${document.visibilityState}, focused=${document.hasFocus()}, search=${document.activeElement === search}`,
          );
        if (mark) {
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
      { container: host, timeout: 8500 },
    );
  let claimed = false;
  try {
    await pointer("fullscreen-pointer-start");
    claimed = true;
    search.focus({ preventScroll: true });
    let revision = await visual("windowed");
    for (const theme of ["light", "dark"] as const) {
      applyPalette(html, theme, resolvePalette(theme));
      const expectedWidth = theme === "dark" ? compactWidth : undefined;
      if (expectedWidth) {
        await fixtureStep("fullscreen-compact-window", async () => {
          await window.setSize(
            new LogicalSize(expectedWidth, windowedSize.height),
          );
          resized = true;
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
      await transition("enter", "fullscreen", () => window.setFullscreen(true));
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
      if (resized) await window.setSize(windowedSize);
    } finally {
      if (style === null) html.removeAttribute("style");
      else html.setAttribute("style", style);
      if (appearance === undefined) delete html.dataset.appearance;
      else html.dataset.appearance = appearance;
      if (claimed) await pointer("fullscreen-pointer-restore");
    }
  }
}
