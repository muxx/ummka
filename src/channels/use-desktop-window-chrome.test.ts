import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { beforeEach, expect, test, vi } from "vitest";
import { observeDesktopWindowChrome } from "./use-desktop-window-chrome.ts";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));

beforeEach(() => {
  vi.resetAllMocks();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

test("applies the newest native mode across a late starting snapshot", async () => {
  const reading = deferred<unknown>();
  const stop = vi.fn();
  const controller = new AbortController();
  const update = vi.fn();
  vi.mocked(listen).mockResolvedValue(stop);
  vi.mocked(invoke).mockReturnValue(reading.promise);
  const started = observeDesktopWindowChrome(update, controller.signal);
  await vi.waitFor(() =>
    expect(invoke).toHaveBeenCalledWith("read_desktop_window_chrome"),
  );
  expect(listen).toHaveBeenCalledWith(
    "desktop-window-chrome-changed",
    expect.any(Function),
    { target: { kind: "Webview", label: "main" } },
  );
  const notice = vi.mocked(listen).mock.calls[0][1];
  notice({
    event: "desktop-window-chrome-changed",
    id: 1,
    payload: { mode: "fullscreenControls", revision: 3 },
  });
  reading.resolve({ mode: "fullscreen", revision: 2 });
  await started;
  expect(update.mock.calls).toEqual([["fullscreenControls"]]);
  notice({
    event: "desktop-window-chrome-changed",
    id: 1,
    payload: { mode: "fullscreen", revision: 4 },
  });
  controller.abort();
  notice({
    event: "desktop-window-chrome-changed",
    id: 1,
    payload: { mode: "windowed", revision: 5 },
  });
  expect(update.mock.calls).toEqual([["fullscreenControls"], ["fullscreen"]]);
  expect(stop).toHaveBeenCalledTimes(1);
});

test("a more recent snapshot outranks older or repeated events", async () => {
  const stop = vi.fn();
  const controller = new AbortController();
  const update = vi.fn();
  vi.mocked(listen).mockResolvedValue(stop);
  vi.mocked(invoke).mockResolvedValue({ mode: "windowed", revision: 4 });
  await observeDesktopWindowChrome(update, controller.signal);
  const notice = vi.mocked(listen).mock.calls[0][1];
  for (const revision of [3, 4]) {
    notice({
      event: "desktop-window-chrome-changed",
      id: 1,
      payload: { mode: "fullscreenControls", revision },
    });
  }
  expect(update.mock.calls).toEqual([["windowed"]]);
  controller.abort();
  expect(stop).toHaveBeenCalledTimes(1);
});

test("closing while registration is pending releases the event handler", async () => {
  const registration = deferred<() => void>();
  const stop = vi.fn();
  const controller = new AbortController();
  const update = vi.fn();
  vi.mocked(listen).mockReturnValue(registration.promise);
  const started = observeDesktopWindowChrome(update, controller.signal);
  controller.abort();
  registration.resolve(stop);
  await started;
  expect(stop).toHaveBeenCalledTimes(1);
  expect(invoke).not.toHaveBeenCalled();
  expect(update).not.toHaveBeenCalled();
});
