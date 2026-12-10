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
beforeEach(() => {
  ipc.mockReset();
});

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

const region = { pageWidth: 600, x: 10, y: 30, width: 2, height: 3 };

test("a region returns the exact binary IPC buffer in display order", async () => {
  const connection = await account();
  ipc.mockResolvedValueOnce({ document: 11, pages: 2 });
  const doc = await connection.openCachedPdf(file);
  const input = Uint8Array.from({ length: 24 }, (_, i) => i);
  ipc.mockResolvedValueOnce(input.buffer);
  const rgba = await doc.renderPageRegion(2, region);
  expect(rgba).toBeInstanceOf(Uint8ClampedArray);
  expect(rgba.buffer).toBe(input.buffer);
  expect(Array.from(rgba)).toEqual(Array.from(input));
  expect(ipc).toHaveBeenLastCalledWith("render_cached_pdf_region", {
    rid: 7,
    document: 11,
    number: 2,
    region,
  });
  for (const invalid of [
    new ArrayBuffer(23),
    new ArrayBuffer(25),
    Array(24).fill(0),
  ]) {
    ipc.mockResolvedValueOnce(invalid);
    await expect(doc.renderPageRegion(1, region)).rejects.toMatchObject({
      reason: "invalid",
    });
  }
});

test("page and physical pixel limits reject out-of-range calls before IPC", async () => {
  const connection = await account();
  ipc.mockResolvedValueOnce({ document: 11, pages: 2 });
  const doc = await connection.openCachedPdf(file);
  for (const number of [-1, 0, 3, 1.5, Infinity])
    await expect(doc.renderPageRegion(number, region)).rejects.toMatchObject({
      reason: "page",
    });
  for (const change of [
    { pageWidth: 0 },
    { pageWidth: 16_777_216 },
    { x: -1 },
    { y: 0.2 },
    { width: 0 },
    { height: NaN },
    { width: 1025 },
    { height: 1025 },
    { x: 599 },
    { y: 16_777_215 },
  ])
    await expect(
      doc.renderPageRegion(1, { ...region, ...change }),
    ).rejects.toMatchObject({ reason: "rasterBounds" });
  expect(ipc).toHaveBeenCalledTimes(2);
  ipc.mockRejectedValueOnce("rasterBounds");
  await expect(
    doc.renderPageRegion(1, { ...region, y: 901 }),
  ).rejects.toMatchObject({ reason: "rasterBounds" });
});

test.each(["document", "account"])(
  "closing the %s suppresses a late raster",
  async (target) => {
    const connection = await account();
    ipc.mockResolvedValueOnce({ document: 11, pages: 2 });
    const doc = await connection.openCachedPdf(file);
    const pending = deferred();
    ipc.mockImplementationOnce(() => pending.promise);
    const image = doc.renderPageRegion(1, region);
    ipc.mockResolvedValueOnce(undefined);
    if (target === "document") await doc.close();
    else await connection.close();
    pending.resolve(new ArrayBuffer(24));
    if (target === "document") {
      await expect(image).rejects.toMatchObject({ reason: "closed" });
      await expect(doc.renderPageRegion(1, region)).rejects.toMatchObject({
        reason: "closed",
      });
    } else {
      await expect(image).rejects.toBe("cancelled");
    }
  },
);

test("size-only reads use the signed document even when page text exceeds its limit", async () => {
  const connection = await account();
  ipc.mockResolvedValueOnce({ document: 11, pages: 4 });
  const doc = await connection.openCachedPdf(file);
  for (const invalid of [0, 1.5, 5])
    await expect(doc.readPageSize(invalid)).rejects.toMatchObject({
      reason: "page",
    });
  ipc.mockRejectedValueOnce("textLimit");
  await expect(doc.readPage(4)).rejects.toMatchObject({ reason: "textLimit" });
  const expected = { number: 4, width: 14000, height: 200 };
  ipc.mockResolvedValueOnce(expected);
  await expect(doc.readPageSize(4)).resolves.toEqual(expected);
  expect(ipc).toHaveBeenLastCalledWith("read_cached_pdf_page_size", {
    rid: 7,
    document: 11,
    number: 4,
  });
  const pending = deferred();
  ipc.mockImplementationOnce(() => pending.promise);
  const result = doc.readPageSize(4);
  await doc.close();
  pending.resolve(expected);
  await expect(result).rejects.toMatchObject({ reason: "closed" });
});

test("dismissing a pending cached open closes its operation before a document ID exists", async () => {
  const connection = await account();
  const controller = new AbortController();
  let stopped!: (reason: unknown) => void;
  ipc.mockImplementation(async (command) => {
    if (command === "prepare_message_media") return 19;
    if (command === "open_cached_pdf")
      return new Promise((_resolve, reject) => {
        stopped = reject;
      });
    if (command === "close_message_media") {
      stopped("closed");
      return null;
    }
    throw Error("Unexpected command");
  });
  const result = connection.openCachedPdf(file, undefined, controller.signal);
  await vi.waitFor(() =>
    expect(ipc).toHaveBeenCalledWith("open_cached_pdf", {
      rid: 7,
      fileId: file,
      operation: 19,
      workspace: undefined,
    }),
  );
  controller.abort();
  await expect(result).rejects.toMatchObject({ reason: "closed" });
  expect(
    ipc.mock.calls.filter(([method]) => method === "close_message_media"),
  ).toEqual([["close_message_media", { rid: 7, operation: 19 }]]);
});
