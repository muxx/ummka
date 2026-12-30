import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { act, render, screen, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { ChannelsFrame } from "./ChannelsFrame.tsx";
import "./workspace-dom.test-utils.ts";

vi.mock("../build-platform.ts", () => ({
  targetPlatform: "darwin",
  isAndroid: false,
  isIPad: () => false,
  isMobile: false,
  usesMacOSOverlay: true,
}));
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<typeof import("@tauri-apps/api/core")>()),
  invoke: vi.fn(),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));

test("the macOS Channels frame shows the brand only while fullscreen controls are out of the content area", async () => {
  const stop = vi.fn();
  vi.mocked(listen).mockResolvedValue(stop);
  vi.mocked(invoke).mockResolvedValue({ mode: "windowed", revision: 1 });
  const { container, unmount } = render(
    <ChannelsFrame
      labels={{
        navigation: "Channels",
        chooseTeam: "Switch team",
        account: "Account",
        closeThread: "Close thread",
      }}
      teamName="Aurora"
      accountName="Alex"
      emptyTitle="Choose a channel"
      channel={{ id: "general", title: "General" }}
      page="conversation"
      navigation={null}
      onNavigation={vi.fn()}
      onTeam={vi.fn()}
      onAccount={vi.fn()}
    >
      <label>
        Draft <input defaultValue="Saved upstream" />
      </label>
    </ChannelsFrame>,
  );
  await waitFor(() =>
    expect(invoke).toHaveBeenCalledWith("read_desktop_window_chrome"),
  );
  const [event, move] = vi.mocked(listen).mock.calls[0];
  expect(event).toBe("desktop-window-chrome-changed");
  const selector = ".channels-bar .channels-fullscreen-brand";
  const brand = container.querySelector<HTMLImageElement>(selector);
  const editor = screen.getByRole<HTMLInputElement>("textbox", {
    name: "Draft",
  });
  editor.focus();
  editor.setSelectionRange(2, 6);
  expect(brand).not.toBeNull();
  expect(brand?.hasAttribute("data-visible")).toBe(false);
  function setMode(
    mode: "windowed" | "fullscreen" | "fullscreenControls",
    revision: number,
  ) {
    act(() => move({ event, id: 1, payload: { mode, revision } }));
    expect(container.querySelector(selector)).toBe(brand);
    expect(brand?.hasAttribute("data-visible")).toBe(mode === "fullscreen");
    expect(document.activeElement).toBe(editor);
    expect([editor.selectionStart, editor.selectionEnd]).toEqual([2, 6]);
  }
  setMode("fullscreen", 2);
  expect(brand?.getAttribute("width")).toBe("74");
  expect(brand?.getAttribute("height")).toBe("22");
  expect(brand?.alt).toBe("");
  setMode("fullscreenControls", 3);
  setMode("fullscreen", 4);
  setMode("windowed", 5);
  unmount();
  expect(stop).toHaveBeenCalledOnce();
});
