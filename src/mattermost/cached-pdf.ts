import { invoke } from "@tauri-apps/api/core";
import { isMattermostId } from "./model-fields.ts";

const reasons = [
  "missing",
  "password",
  "invalid",
  "size",
  "page",
  "textLimit",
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

export async function openCachedPdf(
  rid: number,
  fileId: string,
  whileOpen: <T>(operation: () => Promise<T>) => Promise<T>,
) {
  if (!isMattermostId(fileId)) throw new CachedPdfError("invalid");
  const { document, pages } = await whileOpen(() =>
    pdfCommand<{ document: number; pages: number }>("open_cached_pdf", {
      rid,
      fileId,
    }),
  );
  let closing: Promise<void> | undefined;
  return {
    pages,
    async readPage(number: number) {
      if (closing) throw new CachedPdfError("closed");
      if (!Number.isSafeInteger(number) || number < 1 || number > pages)
        throw new CachedPdfError("page");
      const result = await whileOpen(() =>
        pdfCommand<{
          number: number;
          width: number;
          height: number;
          text: string;
        }>("read_cached_pdf_page", { rid, document, number }),
      );
      if (closing) throw new CachedPdfError("closed");
      return result;
    },
    close() {
      closing ??= pdfCommand<void>("close_cached_pdf", { rid, document });
      return closing;
    },
  };
}
