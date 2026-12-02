import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { isAndroid } from "../build-platform";
import { AppUpdates } from "../updates/AppUpdates";
import * as updates from "../updates/client";
import { EntryWindow } from "./EntryWindow";

test("keeps content in one main landmark and Back outside the drag target", () => {
  const goBack = vi.fn();
  const { rerender } = render(
    <EntryWindow>
      <h1>Connect a server</h1>
    </EntryWindow>,
  );
  expect(
    within(screen.getByRole("main")).getByRole("heading").textContent,
  ).toBe("Connect a server");
  const mobile = ["android", "ios"].includes(
    process.env.TAURI_ENV_PLATFORM ?? "",
  );
  expect(screen.getByRole("main").closest("[data-mobile]") !== null).toBe(
    mobile,
  );
  expect(screen.queryByRole("button")).toBeNull();
  rerender(
    <EntryWindow back={{ label: "Go back", activate: goBack }}>
      <input aria-label="Server address" />
    </EntryWindow>,
  );
  const back = screen.getByRole("button", { name: "Go back" });
  expect(back.hasAttribute("data-tauri-drag-region")).toBe(false);
  expect(
    screen.getByRole("textbox").closest("[data-tauri-drag-region]"),
  ).toBeNull();
  fireEvent.click(back);
  expect(goBack).toHaveBeenCalledOnce();
});

test.skipIf(!isAndroid)(
  "only the GitHub release offers Android updates at first run",
  async () => {
    const check = vi.spyOn(updates, "checkUpdate").mockResolvedValue(null);
    const { unmount } = render(
      <AppUpdates language="en">
        <EntryWindow>Connect</EntryWindow>
      </AppUpdates>,
    );
    try {
      const button = screen.queryByRole("button", {
        name: "Check for updates",
      });
      const release = process.env.UMMKA_RELEASE_UPDATES === "1";
      expect(Boolean(button)).toBe(release);
      expect(check).toHaveBeenCalledTimes(release ? 1 : 0);
      if (button) {
        fireEvent.click(button);
        await screen.findByText(/is up to date/);
      }
    } finally {
      unmount();
      check.mockRestore();
    }
  },
);
