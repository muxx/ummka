import { invoke } from "@tauri-apps/api/core";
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
  const originalScroll = pane.scrollTop;
  let phase = "initial";
  const scrollTrace: (string | number)[][] = [];
  const property = Object.getOwnPropertyDescriptor(
    Element.prototype,
    "scrollTop",
  );
  if (!property?.get || !property.set)
    throw Error("Missing native scroll property");
  const { get: scrollTop, set: setScrollTop } = property;
  const originalProperty = Object.getOwnPropertyDescriptor(pane, "scrollTop");
  const trace = (entry: (string | number)[]) => {
    if (scrollTrace.length >= 100) scrollTrace.shift();
    scrollTrace.push(entry);
  };
  const geometry = (reason: string) => {
    const frame = pane.closest(".timeline-frame")?.getBoundingClientRect();
    trace([
      phase,
      reason,
      pane.scrollTop,
      pane.scrollHeight,
      pane.clientHeight,
      pane.clientWidth,
      frame?.height ?? 0,
      readingOffset(),
    ]);
  };
  const scrolled = () => geometry("scroll-event");
  const resized = new ResizeObserver(() => geometry("size-observer"));
  Object.defineProperty(pane, "scrollTop", {
    configurable: true,
    get() {
      return scrollTop.call(pane);
    },
    set(next: number) {
      trace([phase, "app-scroll-write", next]);
      setScrollTop.call(pane, next);
    },
  });
  pane.addEventListener("scroll", scrolled);
  resized.observe(pane);
  geometry("before");

  const snapshot = () =>
    invoke<{ mode: ChromeMode; revision: number }>(
      "read_desktop_window_chrome",
    );
  const searchBox = () => JSON.stringify(search.getBoundingClientRect());
  const visual = (expected: ChromeMode) =>
    waitFor(
      async () => {
        const state = await snapshot();
        const mark = host.querySelector<HTMLImageElement>(
          ".channels-fullscreen-brand",
        );
        if (
          document.visibilityState !== "visible" ||
          state.mode !== expected ||
          Boolean(mark) !== (expected === "fullscreen") ||
          (await window.isFullscreen()) !== (expected !== "windowed")
        )
          throw Error(
            `Expected ${expected}, got ${state.mode}, lockup=${Boolean(mark)}, page=${document.visibilityState}, focused=${document.hasFocus()}, search=${document.activeElement === search}`,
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
        return state.revision;
      },
      { container: host, timeout: 8500 },
    );
  const failures: string[] = [];
  async function readingGeometry(label: string) {
    try {
      await waitFor(
        () => {
          if (
            document.activeElement !== search ||
            Math.abs(readingOffset() - offset) > 1
          )
            throw Error("Search or reading line is still settling");
        },
        { container: host, timeout: 2000 },
      );
    } catch {
      failures.push(
        `${label} reading=${offset}→${readingOffset()} scroll=${originalScroll}→${pane.scrollTop} document.hasFocus=${document.hasFocus()} search=${document.activeElement === search}`,
      );
      await fixtureStep(`fullscreen-reading-changed-${label}`, async () => {});
    }
  }
  async function physicalKeyboard(label: string) {
    await fixtureStep(`fullscreen-key-${label}`, async () => {
      const native = await invoke("check_system_post_window", {
        prepare: false,
        captureKeyDowns: true,
      });
      let received = false;
      const loaded = (event: KeyboardEvent) => {
        if (
          event.isTrusted &&
          event.key === "ArrowLeft" &&
          event.target === search
        ) {
          received = true;
          event.preventDefault();
        }
      };
      search.addEventListener("keydown", loaded);
      try {
        await pointer("fullscreen-key-check");
        await waitFor(
          () => {
            if (!received) throw Error("No trusted key reached Search");
          },
          { container: host, timeout: 2000 },
        ).catch(() => {});
      } finally {
        search.removeEventListener("keydown", loaded);
        const after = await invoke("check_system_post_window", {
          prepare: false,
          captureKeyDowns: false,
        });
        if (!received) {
          failures.push(
            `${label} AppKit before=${JSON.stringify(native)} after=${JSON.stringify(after)} document.hasFocus=${document.hasFocus()}`,
          );
          await fixtureStep(`fullscreen-key-missing-${label}`, async () => {});
        }
      }
    });
  }
  let claimed = false;
  try {
    await pointer("fullscreen-pointer-start");
    claimed = true;
    search.focus({ preventScroll: true });
    let revision = await visual("windowed");
    await physicalKeyboard("initial");
    await readingGeometry("initial");
    for (const theme of ["light", "dark"] as const) {
      applyPalette(html, theme, resolvePalette(theme));
      const transition = async (
        label: string,
        mode: ChromeMode,
        action: () => Promise<void>,
      ) => {
        await fixtureStep(`fullscreen-${label}-${theme}`, async () => {
          phase = `${label}-${theme}`;
          geometry("before");
          await action();
          const next = await visual(mode);
          if (next <= revision) throw Error(`AppKit did not publish ${mode}`);
          revision = next;
          await physicalKeyboard(`${label}-${theme}`);
          await readingGeometry(`${label}-${theme}`);
          geometry("after");
        });
      };
      await transition("enter", "fullscreen", () => window.setFullscreen(true));
      const layout = searchBox();
      const fullscreenScroll = pane.scrollTop;
      await transition("reveal", "fullscreenControls", () =>
        pointer("fullscreen-pointer-reveal"),
      );
      if (searchBox() !== layout || pane.scrollTop !== fullscreenScroll)
        failures.push(`reveal-${theme} system buttons moved Search or scroll`);
      await transition("hide", "fullscreen", () =>
        pointer("fullscreen-pointer-hide"),
      );
      if (searchBox() !== layout || pane.scrollTop !== fullscreenScroll)
        failures.push(`hide-${theme} system buttons moved Search or scroll`);
      await transition("exit", "windowed", () => window.setFullscreen(false));
      if (Math.abs(pane.scrollTop - originalScroll) > 1)
        failures.push(`exit-${theme} changed the windowed scroll position`);
    }
    if (failures.length)
      throw Error(
        `Fullscreen diagnostics: ${failures.join(" | ")} | scrollTrace=${JSON.stringify(scrollTrace)}`,
      );
  } finally {
    try {
      if (await window.isFullscreen()) await window.setFullscreen(false);
    } finally {
      pane.removeEventListener("scroll", scrolled);
      resized.disconnect();
      if (originalProperty)
        Object.defineProperty(pane, "scrollTop", originalProperty);
      else Reflect.deleteProperty(pane, "scrollTop");
      if (style === null) html.removeAttribute("style");
      else html.setAttribute("style", style);
      if (appearance === undefined) delete html.dataset.appearance;
      else html.dataset.appearance = appearance;
      if (claimed) await pointer("fullscreen-pointer-restore");
    }
  }
}
