import { invoke } from "@tauri-apps/api/core";
import { withMessageMediaOperation } from "./message-media-operation.ts";
import { isMattermostId } from "./model-fields.ts";

const reasons = [
  "missing",
  "password",
  "invalid",
  "size",
  "page",
  "textLimit",
  "rasterBounds",
  "closed",
  "storage",
  "unsupported",
] as const;
type PdfReason = (typeof reasons)[number];

export class CachedPdfError extends Error {
  constructor(readonly reason: PdfReason) {
    super(reason);
    this.name = "CachedPdfError";
  }
}

async function pdfCommand<T>(command: string, data: Record<string, unknown>) {
  try {
    return await invoke<T>(command, data);
  } catch (error) {
    const reason = reasons.find((candidate) => candidate === error);
    if (reason) throw new CachedPdfError(reason);
    throw error;
  }
}

interface PageRegion {
  pageWidth: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

function pixelCount({ pageWidth, x, y, width, height }: PageRegion) {
  const inRange = (value: number, min: number, max: number) =>
    Number.isSafeInteger(value) && value >= min && value <= max;
  const maxPageEdge = 16_777_215;
  if (
    !inRange(pageWidth, 1, maxPageEdge) ||
    !inRange(width, 1, 1024) ||
    !inRange(height, 1, 1024) ||
    !inRange(x, 0, pageWidth - width) ||
    !inRange(y, 0, maxPageEdge - height)
  )
    throw new CachedPdfError("rasterBounds");
  return width * height;
}

export async function openCachedPdf(
  rid: number,
  fileId: string,
  whileOpen: <T>(operation: () => Promise<T>) => Promise<T>,
  workspace?: number,
  signal?: AbortSignal,
) {
  if (workspace === undefined && !isMattermostId(fileId))
    throw new CachedPdfError("invalid");
  const open = (operation?: number) =>
    pdfCommand<{ document: number; pages: number }>("open_cached_pdf", {
      rid,
      fileId,
      workspace,
      operation,
    });
  const { document, pages } = await whileOpen(() =>
    signal
      ? withMessageMediaOperation(rid, signal, (owner) => open(owner.operation))
      : open(),
  );
  let closing: Promise<void> | undefined;
  function checkPage(number: number) {
    if (closing) throw new CachedPdfError("closed");
    if (!Number.isSafeInteger(number) || number < 1 || number > pages)
      throw new CachedPdfError("page");
  }
  async function describe<T>(number: number, command: string) {
    checkPage(number);
    const result = await whileOpen(() =>
      pdfCommand<T>(command, { rid, document, number }),
    );
    if (closing) throw new CachedPdfError("closed");
    return result;
  }
  type PageSize = { number: number; width: number; height: number };
  return {
    pages,
    readPageSize(number: number) {
      return describe<PageSize>(number, "read_cached_pdf_page_size");
    },
    readPage(number: number) {
      return describe<PageSize & { text: string }>(
        number,
        "read_cached_pdf_page",
      );
    },
    async renderPageRegion(number: number, region: PageRegion) {
      checkPage(number);
      const pixels = pixelCount(region);
      const bytes = await whileOpen(() =>
        pdfCommand<ArrayBuffer>("render_cached_pdf_region", {
          rid,
          document,
          number,
          region,
        }),
      );
      if (closing) throw new CachedPdfError("closed");
      if (!(bytes instanceof ArrayBuffer) || bytes.byteLength !== pixels * 4)
        throw new CachedPdfError("invalid");
      return new Uint8ClampedArray(bytes);
    },
    close() {
      closing ??= pdfCommand<void>("close_cached_pdf", { rid, document });
      return closing;
    },
  };
}
