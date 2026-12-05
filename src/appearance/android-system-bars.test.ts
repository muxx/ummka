import { invoke } from "@tauri-apps/api/core";
import { afterEach, expect, it, vi } from "vitest";
import { syncAndroidSystemBars } from "./android-system-bars.ts";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => {}) }));

afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it("uses the visible Android header for icons, including theme changes and Back", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  const screen = document.createElement("dialog");
  screen.open = true;
  screen.dataset.platform = "android";
  screen.dataset.presentation = "screen";
  screen.style.cssText = "background: white; padding: 0";
  const header = document.createElement("header");
  header.style.background = "rgb(242, 245, 248)";
  screen.append(header);
  document.body.append(screen);

  const sync = (dark: boolean) => {
    syncAndroidSystemBars();
    expect(invoke).toHaveBeenLastCalledWith(
      "plugin:system-bars|set_dark_icons",
      { dark },
    );
  };
  sync(true);
  expect(screen.style.getPropertyValue("--status-bar-surface")).toBe(
    "rgb(242, 245, 248)",
  );
  const sheet = document.createElement("dialog");
  sheet.open = true;
  sheet.dataset.platform = "android";
  sheet.dataset.presentation = "actions";
  document.body.append(sheet);
  sync(true);
  expect(invoke).toHaveBeenCalledTimes(1);

  header.style.background = "#18222f";
  sync(false);
  header.style.background = "transparent";
  sync(true);
  const drawer = document.createElement("div");
  drawer.className = "search-drawer-layer";
  drawer.dataset.layout = "screen";
  drawer.style.backgroundColor = "white";
  document.body.append(drawer);
  header.style.background = "#18222f";
  sync(false);
  screen.open = false;
  sync(true);
  drawer.style.backgroundColor = "#18222f";
  sync(false);
  drawer.style.backgroundColor = "white";
  sync(true);
  drawer.remove();
  sync(false);
});
