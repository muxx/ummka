import { invoke } from "@tauri-apps/api/core";
import { beforeEach, expect, test, vi } from "vitest";
import { CachedPdfError } from "./cached-pdf.ts";
import { openAccountRestConnection } from "./native-rest.ts";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const ipc = vi.mocked(invoke);
const file = "f".repeat(26);
function deferred() {
  let resolve!: (value: unknown) => void;
  const promise = new Promise<unknown>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function account() {
  ipc.mockResolvedValueOnce(7);
  return openAccountRestConnection("https://chat.example", "u".repeat(26));
}
beforeEach(() => ipc.mockReset());

test("the signed connection opens a file ID and addresses one exact page", async () => {
  const connection = await account();
  await expect(connection.openCachedPdf("../test.pdf")).rejects.toMatchObject({
    reason: "invalid",
  });
  ipc.mockResolvedValueOnce({ document: 11, pages: 2 });
  const document = await connection.openCachedPdf(file);
  expect(ipc).toHaveBeenLastCalledWith("open_cached_pdf", {
    rid: 7,
    fileId: file,
  });
  expect(document.pages).toBe(2);
  for (const n of [0, 3, 1.5, Number.NaN])
    await expect(document.readPage(n)).rejects.toMatchObject({
      reason: "page",
    });
  const page = { number: 2, width: 220, height: 300, text: "" };
  ipc.mockResolvedValueOnce(page);
  await expect(document.readPage(2)).resolves.toEqual(page);
  expect(ipc).toHaveBeenLastCalledWith("read_cached_pdf_page", {
    rid: 7,
    document: 11,
    number: 2,
  });
  expect(ipc).toHaveBeenCalledTimes(3);
});

test.each(["missing", "password", "invalid", "size", "storage"] as const)(
  "preserves the native %s outcome",
  async (reason) => {
    const connection = await account();
    ipc.mockRejectedValueOnce(reason);
    const error = await connection
      .openCachedPdf(file)
      .catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(CachedPdfError);
    expect(error).toMatchObject({ reason });
  },
);

test("close retires the document once and suppresses a late page", async () => {
  const connection = await account();
  ipc.mockResolvedValueOnce({ document: 11, pages: 3 });
  const document = await connection.openCachedPdf(file);
  const pending = deferred();
  ipc.mockImplementationOnce(() => pending.promise);
  const reading = document.readPage(1);
  ipc.mockResolvedValueOnce(undefined);
  const first = document.close();
  expect(document.close()).toBe(first);
  await first;
  pending.resolve({ number: 1, text: "retired data", width: 100, height: 200 });
  await expect(reading).rejects.toMatchObject({ reason: "closed" });
  await expect(document.readPage(2)).rejects.toMatchObject({
    reason: "closed",
  });
  expect(
    ipc.mock.calls.filter(([command]) => command === "close_cached_pdf"),
  ).toHaveLength(1);
});

test("an account closed during reading does not publish the page", async () => {
  const connection = await account();
  ipc.mockResolvedValueOnce({ document: 11, pages: 2 });
  const doc = await connection.openCachedPdf(file);
  const pending = deferred();
  ipc.mockImplementationOnce(() => pending.promise);
  const reading = doc.readPage(2);
  ipc.mockResolvedValueOnce(undefined);
  await connection.close();
  pending.resolve({
    number: 2,
    text: "resolved after close",
    width: 100,
    height: 200,
  });
  await expect(reading).rejects.toBe("cancelled");
});
