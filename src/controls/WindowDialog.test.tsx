import { invoke } from "@tauri-apps/api/core";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { WindowDialog } from "./WindowDialog.tsx";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  isTauri: () => true,
}));
vi.mock("../build-platform.ts", () => ({ isAndroid: true, isMobile: true }));

test("the Android action sheet reserves the measured navigation bars on open and resize", async () => {
  const native = vi.mocked(invoke);
  native
    .mockResolvedValueOnce({ bottom: 48, left: 0, right: 0 })
    .mockResolvedValueOnce({ bottom: 0, left: 48, right: 0 });
  render(
    <WindowDialog presentation="actions" open aria-label="Message actions" />,
  );
  const sheet = screen.getByRole("dialog", { name: "Message actions" });
  const inset = (edge: string) =>
    sheet.style.getPropertyValue(`--window-dialog-safe-${edge}`);
  expect(native).toHaveBeenCalledWith("plugin:system-bars|navigation_insets");
  await waitFor(() => expect(inset("bottom")).toBe("48px"));
  fireEvent(window, new Event("resize"));
  await waitFor(() => expect(inset("left")).toBe("48px"));
  expect(inset("bottom")).toBe("0px");
});
