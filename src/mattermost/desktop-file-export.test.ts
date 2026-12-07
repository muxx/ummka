import { invoke } from "@tauri-apps/api/core";
import { afterEach, expect, test, vi } from "vitest";
import {
  openAccountRestConnection,
  openNativeRestConnection,
} from "./native-rest.ts";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const ipc = vi.mocked(invoke);
const user = "u".repeat(26),
  post = "p".repeat(26),
  file = "f".repeat(26),
  host = "https://files.example.test";
afterEach(() => {
  vi.unstubAllEnvs();
  ipc.mockReset();
});
async function signed(platform = "darwin") {
  vi.stubEnv("UMMKA_PLATFORM", platform);
  ipc.mockResolvedValueOnce(8);
  const session = await openAccountRestConnection(host, user);
  const save = session.saveAttachment;
  if (!save) throw Error("Missing desktop export");
  return { session, save };
}
test("only a signed desktop connection offers the system dialog", async () => {
  vi.stubEnv("UMMKA_PLATFORM", "android");
  ipc.mockResolvedValue(4);
  expect(await openAccountRestConnection(host, user)).not.toHaveProperty(
    "saveAttachment",
  );
  vi.stubEnv("UMMKA_PLATFORM", "darwin");
  expect(await openNativeRestConnection(host)).not.toHaveProperty(
    "saveAttachment",
  );
  const { save } = await signed();
  ipc.mockResolvedValueOnce(11).mockResolvedValueOnce("saved");
  expect(await save(post, file, "Report.pdf")).toBe("saved");
  expect(ipc.mock.calls.slice(-2)).toEqual([
    ["prepare_file_export", { rid: 8, postId: post, fileId: file }],
    [
      "save_attachment",
      {
        source: "server",
        online: true,
        rid: 8,
        operation: 11,
        suggestedName: "Report.pdf",
      },
    ],
  ]);
});
test("an abort while preparing releases just that request before any panel", async () => {
  const { save } = await signed();
  const controller = new AbortController();
  let resolve!: (value: number) => void;
  ipc.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const result = save(post, file, undefined, controller.signal);
  controller.abort();
  resolve(13);
  expect(await result).toBe("cancelled");
  expect(ipc.mock.lastCall).toEqual([
    "cancel_file_export",
    { rid: 8, operation: 13 },
  ]);
  expect(ipc.mock.calls.some(([name]) => name === "save_attachment")).toBe(
    false,
  );
});
test("a committed file remains saved when an abort races publication; the listener is removed", async () => {
  const { save } = await signed();
  const controller = new AbortController();
  let done!: (v: string) => void;
  ipc
    .mockResolvedValueOnce(22)
    .mockImplementationOnce(
      () =>
        new Promise((ok) => {
          done = ok;
        }),
    )
    .mockResolvedValueOnce(undefined);
  const result = save(post, file, "Zero.txt", controller.signal);
  await vi.waitFor(() =>
    expect(ipc.mock.lastCall?.[0]).toBe("save_attachment"),
  );
  controller.abort();
  done("saved");
  expect(await result).toBe("saved");
  expect(ipc.mock.lastCall).toEqual([
    "cancel_file_export",
    { rid: 8, operation: 22 },
  ]);
  const already = await save(post, file, "Again.txt", controller.signal);
  expect(already).toBe("cancelled");
  expect(
    ipc.mock.calls.filter(([cmd]) => cmd === "prepare_file_export"),
  ).toHaveLength(1);
});

test("closing the account before preparation completes cancels this export", async () => {
  const { session, save } = await signed();
  let fail!: (value: unknown) => void;
  ipc.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        fail = reject;
      }),
  );
  const result = save(post, file, "Document.txt");
  await session.close();
  fail({ kind: "connection", cause: "unknown_connection" });
  expect(await result).toBe("cancelled");
  expect(ipc.mock.calls.some(([name]) => name === "save_attachment")).toBe(
    false,
  );
});

test("completion detaches the abort signal before a later user action", async () => {
  const { save } = await signed();
  const controller = new AbortController();
  ipc.mockResolvedValueOnce(15).mockResolvedValueOnce("saved");
  expect(await save(post, file, "Document.txt", controller.signal)).toBe(
    "saved",
  );
  controller.abort();
  expect(ipc.mock.calls.some(([name]) => name === "cancel_file_export")).toBe(
    false,
  );
});

test("a retired export owner skips its panel and unrelated errors stay visible", async () => {
  const { session, save } = await signed();
  ipc.mockResolvedValueOnce(null);
  expect(await save(post, file)).toBe("cancelled");
  expect(ipc.mock.lastCall?.[0]).toBe("prepare_file_export");
  for (const failure of [
    { kind: "connection", cause: "unknown_connection" },
    { kind: "transport", cause: "session_unavailable" },
  ]) {
    ipc.mockRejectedValueOnce(failure);
    await expect(save(post, file)).rejects.toEqual(failure);
  }
  await session.close();
  ipc.mockClear();
  expect(await save(post, file)).toBe("cancelled");
  expect(ipc).not.toHaveBeenCalled();
});

test("an offline Save As reads only the selected signed cache and reports a miss", async () => {
  const { session } = await signed();
  for (const result of ["missing", "saved"] as const) {
    ipc.mockResolvedValueOnce(27).mockResolvedValueOnce(result);
    expect(await session.saveCachedAttachment?.(post, file, "Local.pdf")).toBe(
      result,
    );
    expect(ipc.mock.calls.slice(-2)).toEqual([
      ["prepare_file_export", { rid: 8, postId: post, fileId: file }],
      [
        "save_attachment",
        {
          source: "cache",
          online: false,
          rid: 8,
          operation: 27,
          suggestedName: "Local.pdf",
        },
      ],
    ]);
  }
  await session.close();
  ipc.mockClear();
  expect(await session.saveCachedAttachment?.(post, file)).toBe("cancelled");
  expect(ipc).not.toHaveBeenCalled();
  vi.stubEnv("UMMKA_PLATFORM", "android");
  ipc.mockResolvedValue(4);
  expect(await openAccountRestConnection(host, user)).not.toHaveProperty(
    "saveCachedAttachment",
  );
  vi.stubEnv("UMMKA_PLATFORM", "darwin");
  expect(await openNativeRestConnection(host)).not.toHaveProperty(
    "saveCachedAttachment",
  );
});

test("Linux releases the prepared export when its history refresh cannot proceed", async () => {
  const { session, save } = await signed("linux");
  const invalid = { kind: "refresh_post", channel: "invalid" };
  ipc
    .mockResolvedValueOnce(14)
    .mockRejectedValueOnce(invalid)
    .mockResolvedValueOnce(undefined);
  await expect(save(post, file)).rejects.toBe("unavailable");
  expect(ipc.mock.lastCall).toEqual([
    "cancel_file_export",
    { rid: 8, operation: 14 },
  ]);
  await session.close();
});
