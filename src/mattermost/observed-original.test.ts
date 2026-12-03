import { expect, test, vi } from "vitest";
import {
  createOriginalObservations,
  type ObservedOriginal,
} from "./observed-original.ts";
import type { OriginalAcquisitionOptions } from "./original-acquisition.ts";

const file = "a".repeat(26);
function gate<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { promise, resolve, reject };
}
const turn = () => Promise.resolve();
const sink = () => vi.fn<(state: ObservedOriginal) => void>();

test("concurrent readers share one inspection and acquisition, and a returning reader receives exact progress", async () => {
  const disk = gate<boolean>(),
    transfer = gate<{ status: "ready"; size: bigint }>();
  const present = vi.fn(() => disk.promise);
  const acquire = vi.fn(
    (_id: string, _options: OriginalAcquisitionOptions) => transfer.promise,
  );
  const activity = createOriginalObservations(present, acquire);
  const a = sink(),
    b = sink(),
    c = sink();
  const left = activity.observe(file, a),
    right = activity.observe(file, b);
  expect(present).toHaveBeenCalledTimes(1);
  expect(b).toHaveBeenLastCalledWith({ status: "checking" });
  disk.resolve(false);
  await turn();
  expect(a).toHaveBeenLastCalledWith({ status: "missing" });
  left.start();
  right.start();
  const [{ signal, onProgress }] = acquire.mock.calls.map(
    ([, options]) => options,
  );
  expect(acquire).toHaveBeenCalledTimes(1);
  const high = 9007199254740993n;
  onProgress?.({ writtenBytes: high, totalBytes: null });
  left.close();
  right.close();
  left.cancel();
  expect(signal?.aborted).toBe(false);
  onProgress?.({ writtenBytes: high + 1n, totalBytes: null });
  const reopen = activity.observe(file, c);
  expect(c.mock.calls).toEqual([
    [{ status: "receiving", writtenBytes: high + 1n, totalBytes: null }],
  ]);
  expect(a).toHaveBeenLastCalledWith({
    status: "receiving",
    writtenBytes: high,
    totalBytes: null,
  });
  expect(present).toHaveBeenCalledTimes(1);
  reopen.close();
  transfer.resolve({ status: "ready", size: high + 1n });
  await turn();
  present.mockResolvedValueOnce(true);
  const after = activity.observe(file, c);
  await turn();
  expect(present).toHaveBeenCalledTimes(2);
  expect(c).toHaveBeenLastCalledWith({ status: "ready" });
  after.close();
});

test("explicit cancellation is scoped, waits for native publication and ignores a late initial inspection", async () => {
  const disk = gate<boolean>(),
    first = gate<{ status: "cancelled" }>(),
    retry = gate<{ status: "ready"; size: bigint }>();
  const present = vi.fn(() => disk.promise);
  const acquire = vi
    .fn<Parameters<typeof createOriginalObservations>[1]>()
    .mockImplementationOnce(() => first.promise)
    .mockImplementationOnce(() => retry.promise);
  const activity = createOriginalObservations(present, acquire),
    a = sink(),
    b = sink();
  const left = activity.observe(file, a),
    right = activity.observe(file, b);
  const sibling = activity.observe("b".repeat(26), sink());
  left.start();
  const opts = acquire.mock.calls[0][1];
  opts.onProgress?.({ writtenBytes: 4n, totalBytes: 10n });
  sibling.cancel();
  expect(opts.signal?.aborted).toBe(false);
  right.cancel();
  left.start();
  expect(opts.signal?.aborted).toBe(true);
  opts.onProgress?.({ writtenBytes: 5n, totalBytes: 10n });
  expect(b).toHaveBeenLastCalledWith({
    status: "cancelling",
    writtenBytes: 4n,
    totalBytes: 10n,
  });
  expect(acquire).toHaveBeenCalledTimes(1);
  first.resolve({ status: "cancelled" });
  await turn();
  expect(a).toHaveBeenLastCalledWith({ status: "cancelled" });
  right.start();
  left.cancel();
  retry.resolve({ status: "ready", size: 10n });
  await turn();
  disk.resolve(false);
  await turn();
  expect(a).toHaveBeenLastCalledWith({ status: "ready" });
  expect(acquire).toHaveBeenCalledTimes(2);
});

test("busy or a storage failure is visible, closing a connection retires every handle and suppresses late events", async () => {
  const present = vi
    .fn()
    .mockRejectedValueOnce("history_storage_unavailable")
    .mockResolvedValue(false);
  const delayed = gate<{ status: "ready"; size: bigint }>();
  const acquire = vi
    .fn<Parameters<typeof createOriginalObservations>[1]>()
    .mockResolvedValueOnce({ status: "busy" })
    .mockImplementationOnce(() => delayed.promise);
  const activity = createOriginalObservations(present, acquire),
    a = sink();
  const own = activity.observe(file, a);
  await turn();
  expect(a).toHaveBeenLastCalledWith({
    status: "failed",
    error: "history_storage_unavailable",
  });
  own.start();
  await turn();
  expect(a).toHaveBeenLastCalledWith({ status: "busy" });
  own.start();
  const last = acquire.mock.calls[1][1];
  activity.close();
  expect(last.signal?.aborted).toBe(true);
  delayed.resolve({ status: "ready", size: 0n });
  last.onProgress?.({ writtenBytes: 1n, totalBytes: null });
  await turn();
  own.start();
  own.cancel();
  expect(acquire).toHaveBeenCalledTimes(2);
  expect(a).toHaveBeenLastCalledWith({ status: "closed" });
  own.close();
});

test("retire disables every observer before delivering any terminal callback", async () => {
  const left = "a".repeat(26),
    right = "b".repeat(26);
  const acquisition = gate<{ status: "cancelled" }>();
  const acquire = vi.fn(
    (_id: string, _options: OriginalAcquisitionOptions) => acquisition.promise,
  );
  const activity = createOriginalObservations(async () => false, acquire);
  const changed = sink();
  const first = activity.observe(left, (state) => {
    if (state.status !== "closed") return;
    second.cancel();
    acquire.mock.calls[0][1].onProgress?.({
      writtenBytes: 4n,
      totalBytes: 8n,
    });
  });
  const second = activity.observe(right, changed);
  second.start();
  activity.close();
  acquisition.resolve({ status: "cancelled" });
  await turn();
  expect(changed.mock.calls).toEqual([
    [{ status: "checking" }],
    [{ status: "receiving", writtenBytes: 0n, totalBytes: null }],
    [{ status: "closed" }],
  ]);
  expect(acquire.mock.calls[0][1].signal?.aborted).toBe(true);
  first.close();
  second.close();
});

test("a failed download can be retried explicitly without affecting another file", async () => {
  const left = gate<{ status: "cancelled" }>();
  const right = gate<{ status: "ready"; size: bigint }>();
  const retry = gate<{ status: "ready"; size: bigint }>();
  const acquire = vi
    .fn<Parameters<typeof createOriginalObservations>[1]>()
    .mockReturnValueOnce(left.promise)
    .mockReturnValueOnce(right.promise)
    .mockReturnValueOnce(retry.promise);
  const original = createOriginalObservations(async () => false, acquire);
  const first = sink();
  const second = sink();
  const reader = original.observe(file, first);
  const sibling = original.observe("b".repeat(26), second);
  reader.start();
  sibling.start();

  left.reject("transport");
  await turn();
  expect(first).toHaveBeenLastCalledWith({
    status: "failed",
    error: "transport",
  });
  acquire.mock.calls[0][1].onProgress?.({
    writtenBytes: 99n,
    totalBytes: null,
  });
  expect(first).toHaveBeenLastCalledWith({
    status: "failed",
    error: "transport",
  });
  expect(acquire).toHaveBeenCalledTimes(2);

  reader.start();
  acquire.mock.calls[2][1].onProgress?.({ writtenBytes: 1n, totalBytes: 2n });
  expect(first).toHaveBeenLastCalledWith({
    status: "receiving",
    writtenBytes: 1n,
    totalBytes: 2n,
  });
  expect(second).toHaveBeenLastCalledWith({
    status: "receiving",
    writtenBytes: 0n,
    totalBytes: null,
  });
  right.resolve({ status: "ready", size: 0n });
  retry.resolve({ status: "ready", size: 2n });
  await turn();
  expect(first).toHaveBeenLastCalledWith({ status: "ready" });
  expect(second).toHaveBeenLastCalledWith({ status: "ready" });
  reader.close();
  sibling.close();
});

test("an observer detached during retirement stops receiving, while another reader still gets closed", async () => {
  const activity = createOriginalObservations(async () => false, vi.fn());
  const leaving = sink();
  const staying = sink();
  const otherFile = "b".repeat(26);
  let detach = () => {};
  activity.observe(file, (state) => {
    if (state.status === "closed") detach();
  });
  detach = activity.observe(otherFile, leaving).close;
  activity.observe(otherFile, staying);
  await turn();
  activity.close();
  expect(leaving).toHaveBeenLastCalledWith({ status: "missing" });
  expect(staying).toHaveBeenLastCalledWith({ status: "closed" });
});

test.each([true, false])(
  "export acquisition stops when the last observer leaves (reader %s)",
  async (reader) => {
    const transfer = gate<{ status: "cancelled" }>();
    const acquire = vi.fn(
      (_id: string, _options: OriginalAcquisitionOptions) => transfer.promise,
    );
    const originals = createOriginalObservations(async () => false, acquire);
    const save = originals.observe(file, sink());
    await turn();
    save.start("whileObserved");
    const other = reader ? originals.observe(file, sink()) : undefined;
    const signal = acquire.mock.calls[0][1].signal;
    save.close();
    expect(signal?.aborted).toBe(!reader);
    other?.close();
    expect(signal?.aborted).toBe(true);
    transfer.resolve({ status: "cancelled" });
    await turn();
    originals.close();
  },
);
