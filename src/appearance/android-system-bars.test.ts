import { invoke } from "@tauri-apps/api/core";
import { fireEvent, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  observeAndroidNavigationInsets,
  syncAndroidSystemBars,
} from "./android-system-bars.ts";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => {}) }));

afterEach(() => {
  document.body.replaceChildren();
  vi.clearAllMocks();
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

it("measures navigation before the first menu and retains the inset until the new window is measured", async () => {
  const native = vi.mocked(invoke);
  native
    .mockResolvedValueOnce({ bottom: 48, left: 0, right: 0 })
    .mockResolvedValueOnce({ bottom: 0, left: 48, right: 0 });
  const controller = new AbortController();
  const style = document.documentElement.style;
  try {
    await observeAndroidNavigationInsets(controller.signal);
    expect(native).toHaveBeenCalledExactlyOnceWith(
      "plugin:system-bars|navigation_insets",
    );
    expect(style.getPropertyValue("--android-navigation-bottom")).toBe("48px");
    fireEvent(window, new Event("resize"));
    expect(style.getPropertyValue("--android-navigation-bottom")).toBe("48px");
    await waitFor(() =>
      expect(style.getPropertyValue("--android-navigation-left")).toBe("48px"),
    );
    expect(style.getPropertyValue("--android-navigation-bottom")).toBe("0px");
  } finally {
    controller.abort();
    for (const edge of ["bottom", "left", "right"])
      style.removeProperty(`--android-navigation-${edge}`);
  }
});

it("keeps the WebView safe area available when Android cannot measure at startup", async () => {
  const failure = new Error("Window insets are not available");
  vi.mocked(invoke).mockRejectedValueOnce(failure);
  const report = vi.spyOn(console, "error").mockImplementation(() => {});
  const controller = new AbortController();
  try {
    await observeAndroidNavigationInsets(controller.signal);
    expect(report).toHaveBeenCalledWith(
      "Could not read Android navigation insets",
      failure,
    );
    for (const edge of ["bottom", "left", "right"])
      expect(
        document.documentElement.style.getPropertyValue(
          `--android-navigation-${edge}`,
        ),
      ).toBe("");
  } finally {
    controller.abort();
    report.mockRestore();
  }
});
