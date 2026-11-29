import { invoke } from "@tauri-apps/api/core";
import { afterEach, expect, test, vi } from "vitest";
import { openAndroidOriginal } from "./android-original-viewer.ts";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const ipc = vi.mocked(invoke);
const post = "p".repeat(26);
const file = "f".repeat(26);
const owner = { rid: 7, operation: 21 };
afterEach(() => ipc.mockReset());

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test("cancelling before preparation cannot create a native operation", async () => {
  await expect(
    openAndroidOriginal(7, post, file, AbortSignal.abort()),
  ).resolves.toBe("cancelled");
  expect(ipc).not.toHaveBeenCalled();
});

test("cancelling during preparation releases the new operation without opening an Android viewer", async () => {
  const controller = new AbortController();
  const prepared = deferred<number>();
  ipc
    .mockImplementationOnce(() => prepared.promise)
    .mockResolvedValueOnce(undefined);
  const shown = openAndroidOriginal(7, post, file, controller.signal);
  controller.abort();
  prepared.resolve(21);
  await expect(shown).resolves.toBe("cancelled");
  expect(ipc.mock.calls).toEqual([
    ["prepare_original_viewer", { rid: 7, postId: post, fileId: file }],
    ["cancel_original_viewer", owner],
  ]);
});

test("closing the account during cancellation of preparation leaves no pending handoff", async () => {
  const controller = new AbortController();
  const prepared = deferred<number>();
  ipc
    .mockImplementationOnce(() => prepared.promise)
    .mockRejectedValueOnce({ kind: "connection", cause: "unknown_connection" });
  const operation = openAndroidOriginal(7, post, file, controller.signal);
  controller.abort();
  prepared.resolve(21);
  await expect(operation).resolves.toBe("cancelled");
  expect(ipc.mock.calls).toEqual([
    ["prepare_original_viewer", { rid: 7, postId: post, fileId: file }],
    ["cancel_original_viewer", owner],
  ]);
});

test.each(["chooser_opened", "cancelled"])(
  "the outcome from Android wins a simultaneous abort (%s)",
  async (actual) => {
    const controller = new AbortController();
    const response = deferred<string>();
    ipc
      .mockResolvedValueOnce(21)
      .mockImplementationOnce(() => response.promise)
      .mockResolvedValueOnce(undefined);
    const operation = openAndroidOriginal(7, post, file, controller.signal);
    await vi.waitFor(() =>
      expect(ipc).toHaveBeenCalledWith("show_original_viewer", owner),
    );
    controller.abort();
    response.resolve(actual);
    await expect(operation).resolves.toBe(actual);
    expect(ipc).toHaveBeenCalledWith("cancel_original_viewer", owner);
  },
);

test("an account or file error reaches the caller and subsequent cancellation has no native side effect", async () => {
  const controller = new AbortController();
  const denied = {
    kind: "server",
    error: { status_code: 403, id: "fixture.permissions" },
    history_limited: true,
  };
  ipc.mockResolvedValueOnce(21).mockRejectedValueOnce(denied);
  await expect(
    openAndroidOriginal(7, post, file, controller.signal),
  ).rejects.toBe(denied);
  controller.abort();
  expect(ipc).toHaveBeenCalledTimes(2);
});

test("closure of a prepared connection takes back the pending handoff", async () => {
  ipc
    .mockResolvedValueOnce(21)
    .mockRejectedValueOnce({ kind: "connection", cause: "unknown_connection" });
  await expect(openAndroidOriginal(7, post, file)).resolves.toBe("cancelled");
});
