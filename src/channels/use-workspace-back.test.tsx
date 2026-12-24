import { listen } from "@tauri-apps/api/event";
import { cleanup, fireEvent, renderHook } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import {
  isAndroid,
  targetPlatform,
  usesCommandKey,
} from "../build-platform.ts";
import { useWorkspaceBack } from "./use-workspace-back.ts";

let press: () => void;
vi.mock("@tauri-apps/api/app", () => ({
  onBackButtonPress: async (listener: () => void) => {
    press = listener;
    return { unregister() {} };
  },
}));

afterEach(cleanup);

test.each(isAndroid ? ["Escape", "Android Back"] : ["Escape"])(
  "%s only reaches the top dialog or its own attachment",
  (key) => {
    const editor = document.createElement("dialog");
    const opener = editor.appendChild(document.createElement("button"));
    const other = document.createElement("dialog");
    const cancel = vi.fn((event: Event) => event.preventDefault());
    other.addEventListener("cancel", cancel);
    editor.open = other.open = true;
    document.body.append(editor, other);
    const close = vi.fn();
    const leave = vi.fn();
    const back = () => {
      if (key === "Escape") fireEvent.keyDown(window, { key });
      else press();
    };
    try {
      renderHook(() => useWorkspaceBack({ opener, close }, leave));
      back();
      expect(cancel).toHaveBeenCalledOnce();
      expect(close).not.toHaveBeenCalled();
      other.remove();
      opener.focus();
      back();
      expect(close).toHaveBeenCalledOnce();
      expect(leave).not.toHaveBeenCalled();
    } finally {
      other.remove();
      editor.remove();
    }
  },
);

test("Escape respects composition and events already handled in a field", () => {
  const close = vi.fn();
  renderHook(() => useWorkspaceBack(false, close));
  fireEvent.keyDown(window, { key: "Escape", isComposing: true });
  const handled = new KeyboardEvent("keydown", {
    key: "Escape",
    cancelable: true,
  });
  handled.preventDefault();
  fireEvent(window, handled);
  expect(close).not.toHaveBeenCalled();
  expect(fireEvent.keyDown(window, { key: "Escape" })).toBe(false);
  expect(close).toHaveBeenCalledOnce();
});

vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));

test.skipIf(!usesCommandKey && targetPlatform !== "linux")(
  "Native mouse Back uses the current modal state and ignores late releases",
  async () => {
    const stop = vi.fn();
    vi.mocked(listen).mockResolvedValue(stop);
    const run = vi.fn();
    const view = renderHook(
      (blocked: boolean) => useWorkspaceBack(blocked, null, null, run),
      { initialProps: false },
    );
    expect(listen).toHaveBeenCalledWith(
      "desktop-mouse-back",
      expect.any(Function),
      { target: { kind: "Webview", label: "main" } },
    );
    const release = vi.mocked(listen).mock.calls[0][1];
    const event = { event: "desktop-mouse-back", id: 1, payload: null };
    release(event);
    expect(run).toHaveBeenCalledOnce();
    view.rerender(true);
    release(event);
    view.unmount();
    release(event);
    expect(run).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(stop).toHaveBeenCalledOnce());
  },
);
