import { invoke } from "@tauri-apps/api/core";
import { afterEach, expect, test, vi } from "vitest";
import {
  openAccountRestConnection,
  openNativeRestConnection,
} from "./native-rest.ts";

type Counts = { writtenBytes: string; totalBytes: string | null };
const handles = vi.hoisted(() => ({
  progress: undefined as ((counts: Counts) => void) | undefined,
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  Channel: class {
    constructor(receive: (counts: Counts) => void) {
      handles.progress = receive;
    }
  },
}));
const ipc = vi.mocked(invoke),
  site = "https://mm.example.test/suite",
  user = "u".repeat(26),
  file = "f".repeat(26);
function hold<T>() {
  let resolve!: (result: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { resolve, reject, promise };
}
async function signed() {
  ipc.mockResolvedValueOnce(7);
  return openAccountRestConnection(site, user);
}
afterEach(() => {
  ipc.mockReset();
  handles.progress = undefined;
});

test("only the signed account exposes original acquisition and a pre-cancelled request performs no IPC", async () => {
  ipc.mockResolvedValueOnce(17);
  const anonymous = await openNativeRestConnection(site);
  expect(anonymous).not.toHaveProperty("acquireOriginal");
  expect(anonymous).not.toHaveProperty("observeOriginal");
  const account = await signed();
  ipc.mockClear();
  await expect(
    account.acquireOriginal(file, { signal: AbortSignal.abort() }),
  ).resolves.toEqual({ status: "cancelled" });
  expect(ipc).not.toHaveBeenCalled();
});

test("reported native counters preserve all 64 bits and notifications stop as soon as acquisition completes", async () => {
  const account = await signed(),
    receiving = hold<{ status: "ready"; size: string }>(),
    update = vi.fn();
  ipc.mockResolvedValueOnce(15).mockImplementationOnce(() => receiving.promise);
  const result = account.acquireOriginal(file, { onProgress: update });
  await vi.waitFor(() => expect(handles.progress).toBeTypeOf("function"));
  handles.progress?.({ writtenBytes: "9007199254740993", totalBytes: null });
  handles.progress?.({
    writtenBytes: "9007199254740995",
    totalBytes: "18446744073709551615",
  });
  expect(update.mock.calls).toEqual([
    [{ writtenBytes: 9007199254740993n, totalBytes: null }],
    [{ writtenBytes: 9007199254740995n, totalBytes: 18446744073709551615n }],
  ]);
  receiving.resolve({ status: "ready", size: "18446744073709551615" });
  await expect(result).resolves.toEqual({
    status: "ready",
    size: 18446744073709551615n,
  });
  handles.progress?.({ writtenBytes: "0", totalBytes: "0" });
  expect(update).toHaveBeenCalledTimes(2);
});

test("abort between prepare and receive consumes the new handle without starting a file request", async () => {
  const account = await signed(),
    ready = hold<number>(),
    controller = new AbortController();
  ipc
    .mockClear()
    .mockImplementationOnce(() => ready.promise)
    .mockResolvedValueOnce(undefined);
  const result = account.acquireOriginal(file, { signal: controller.signal });
  controller.abort();
  ready.resolve(11);
  await expect(result).resolves.toEqual({ status: "cancelled" });
  expect(ipc.mock.calls).toEqual([
    ["prepare_original_acquisition", { rid: 7, fileId: file }],
    ["cancel_original_acquisition", { rid: 7, operation: 11 }],
  ]);
});

test("atomic publication can win a cancellation while pending progress is already ignored", async () => {
  const account = await signed(),
    received = hold<unknown>(),
    controller = new AbortController(),
    update = vi.fn();
  ipc
    .mockResolvedValueOnce(9)
    .mockImplementationOnce(() => received.promise)
    .mockResolvedValueOnce(undefined);
  const result = account.acquireOriginal(file, {
    signal: controller.signal,
    onProgress: update,
  });
  await vi.waitFor(() => expect(handles.progress).toBeTypeOf("function"));
  controller.abort();
  handles.progress?.({ writtenBytes: "10", totalBytes: "10" });
  received.resolve({ status: "ready", size: "10" });
  await expect(result).resolves.toEqual({ status: "ready", size: 10n });
  expect(update).not.toHaveBeenCalled();
  expect(ipc).toHaveBeenCalledWith("cancel_original_acquisition", {
    rid: 7,
    operation: 9,
  });
});

test("closing a signed connection while preparation completes cancels only its returned operation", async () => {
  const account = await signed(),
    prepared = hold<number>();
  ipc
    .mockClear()
    .mockImplementationOnce(() => prepared.promise)
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce(undefined);
  const pending = account.acquireOriginal(file);
  await account.close();
  prepared.resolve(31);
  await expect(pending).resolves.toEqual({ status: "cancelled" });
  expect(ipc.mock.calls.map(([cmd]) => cmd)).toEqual([
    "prepare_original_acquisition",
    "close_rest_connection",
    "cancel_original_acquisition",
  ]);
});

test("closing the active connection discards a late ready result and progress", async () => {
  const account = await signed();
  const receiving = hold<{ status: "ready"; size: string }>();
  const update = vi.fn();
  ipc.mockResolvedValueOnce(15).mockImplementationOnce(() => receiving.promise);
  const result = account.acquireOriginal(file, { onProgress: update });
  await vi.waitFor(() => expect(handles.progress).toBeTypeOf("function"));
  await account.close();
  handles.progress?.({ writtenBytes: "32", totalBytes: "32" });
  receiving.resolve({ status: "ready", size: "32" });
  await expect(result).resolves.toEqual({ status: "cancelled" });
  expect(update).not.toHaveBeenCalled();
  expect(ipc).toHaveBeenCalledWith("cancel_original_acquisition", {
    rid: 7,
    operation: 15,
  });
  await expect(account.acquireOriginal(file)).rejects.toBe(
    "unknown_connection",
  );
});

test("presence uses only signed local IPC and drops a late positive result", async () => {
  const account = await signed();
  ipc.mockClear().mockResolvedValueOnce(false);
  await expect(account.hasCachedOriginal(file)).resolves.toBe(false);
  expect(ipc.mock.calls).toEqual([
    ["has_cached_original", { rid: 7, fileId: file }],
  ]);
  const lookup = hold<boolean>();
  ipc
    .mockImplementationOnce(() => lookup.promise)
    .mockResolvedValueOnce(undefined);
  const result = account.hasCachedOriginal(file);
  await account.close();
  lookup.resolve(true);
  await expect(result).rejects.toBe("cancelled");
  await expect(account.hasCachedOriginal(file)).rejects.toBe(
    "unknown_connection",
  );
});

test("the signed connection owns a pending original inspection and retires it even if IPC answers late", async () => {
  const account = await signed(),
    pending = hold<boolean>(),
    changed = vi.fn();
  ipc
    .mockClear()
    .mockImplementationOnce(() => pending.promise)
    .mockResolvedValueOnce(undefined);
  const handle = account.observeOriginal(file, changed);
  expect(ipc.mock.calls).toEqual([
    ["has_cached_original", { rid: 7, fileId: file }],
  ]);
  await account.close();
  pending.resolve(true);
  await Promise.resolve();
  handle.start();
  expect(changed.mock.calls).toEqual([
    [{ status: "checking" }],
    [{ status: "closed" }],
  ]);
  expect(ipc.mock.calls.map(([action]) => action)).toEqual([
    "has_cached_original",
    "close_rest_connection",
  ]);
  handle.close();
});

test("device sign-out retires the observed native writer and ignores its late receipt", async () => {
  const account = await signed();
  const receiving = hold<{ status: "ready"; size: string }>();
  const started = hold<void>();
  const changed = vi.fn();
  ipc.mockClear().mockImplementation(async (command) => {
    switch (command) {
      case "has_cached_original":
        return false;
      case "prepare_original_acquisition":
        return 15;
      case "receive_original_acquisition":
        started.resolve();
        return receiving.promise;
      case "sign_out_on_device":
        return "removed";
      case "cancel_original_acquisition":
        return;
      default:
        throw Error(command);
    }
  });
  const observer = account.observeOriginal(file, changed);
  observer.start();
  await started.promise;
  handles.progress?.({ writtenBytes: "16", totalBytes: "32" });
  await expect(account.signOutOnDevice()).resolves.toBe("removed");
  observer.start();
  observer.cancel();
  handles.progress?.({ writtenBytes: "32", totalBytes: "32" });
  receiving.resolve({ status: "ready", size: "32" });
  await ipc.mock.results[2].value;
  await Promise.resolve();
  expect(changed.mock.calls).toEqual([
    [{ status: "checking" }],
    [{ status: "receiving", writtenBytes: 0n, totalBytes: null }],
    [{ status: "receiving", writtenBytes: 16n, totalBytes: 32n }],
    [{ status: "closed" }],
  ]);
  expect(ipc.mock.calls.map(([command]) => command)).toEqual([
    "has_cached_original",
    "prepare_original_acquisition",
    "receive_original_acquisition",
    "sign_out_on_device",
    "cancel_original_acquisition",
  ]);
  expect(ipc).toHaveBeenLastCalledWith("cancel_original_acquisition", {
    rid: 7,
    operation: 15,
  });
  observer.close();
});
