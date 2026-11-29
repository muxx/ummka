import { invoke } from "@tauri-apps/api/core";
import { CachedPdfError } from "../../src/mattermost/cached-pdf.ts";
import { openAccountRestConnection } from "../../src/mattermost/native-rest.ts";

async function rejects(operation: Promise<unknown>, reason: string) {
  try {
    await operation;
  } catch (failure) {
    if (
      (failure instanceof CachedPdfError ? failure.reason : failure) === reason
    )
      return;
    throw Error(`PDF expected ${reason}, received ${String(failure)}`);
  }
  throw Error(`PDF expected rejection ${reason}`);
}

async function checkUnicode(
  connection: Awaited<ReturnType<typeof openAccountRestConnection>>,
) {
  const doc = await connection.openCachedPdf("u".repeat(26));
  try {
    const first = (await doc.readPage(1)).text;
    // PDFKit may join these two positioned runs with a space or line break.
    if (
      doc.pages !== 4 ||
      (navigator.userAgent.includes("Android")
        ? first !== "𝄞Я\r\nxЯ𝄞"
        : !/^𝄞Я(?: |\r\n?|\n)?xЯ𝄞$/u.test(first))
    )
      throw Error(`PDF ToUnicode text order ${JSON.stringify(first)}`);
    // The surrogate pair straddles two 1,024-unit blocks in the Android reader.
    if ((await doc.readPage(2)).text !== `${"x".repeat(1023)}𝄞Я`)
      throw Error("PDF Unicode across extraction blocks");
    if ((await doc.readPage(3)).text !== "𝄞".repeat(32768))
      throw Error("PDF exact UTF-16 limit with supplementary characters");
    await rejects(doc.readPage(4), "textLimit");
  } finally {
    await doc.close();
  }
}

// This WebView is in a fresh process after both authenticated originals were saved.
export async function checkCachedPdf(root: string) {
  const id = "f".repeat(26);
  const first = await openAccountRestConnection(
    `${root}/pdf-first`,
    "Abc01234567890123456789012",
  );
  const second = await openAccountRestConnection(
    `${root}/pdf-second`,
    "b".repeat(26),
  );
  try {
    await rejects(first.openCachedPdf("n".repeat(26)), "missing");
    await rejects(first.openCachedPdf("l".repeat(26)), "password");
    await rejects(first.openCachedPdf("b".repeat(26)), "invalid");
    await checkUnicode(first);
    const doc = await first.openCachedPdf(id);
    const other = await second.openCachedPdf(id);
    if (doc.pages !== 5 || other.pages !== 1)
      throw Error("PDF cached account page counts");
    try {
      const rotated = await doc.readPage(2);
      if (
        rotated.number !== 2 ||
        rotated.width !== 200 ||
        rotated.height !== 300 ||
        rotated.text !== "Polar page two"
      )
        throw Error(`rotated PDF page ${JSON.stringify(rotated)}`);
      if (
        (await doc.readPage(1)).text !== "Polar page one" ||
        (await doc.readPage(3)).text !== "" ||
        (await other.readPage(1)).text !== "Separate account"
      )
        throw Error("PDF text, empty scan or account ownership");
      await rejects(doc.readPage(6), "page");
      await rejects(doc.readPage(4), "textLimit");
      if ((await doc.readPage(5)).text !== "x".repeat(65536))
        throw Error("PDF exact UTF-16 page limit");
      const native = await invoke<{ document: number }>("open_cached_pdf", {
        rid: first.rid,
        fileId: id,
      });
      await rejects(
        invoke("read_cached_pdf_page", {
          rid: second.rid,
          document: native.document,
          number: 1,
        }),
        "closed",
      );
      await invoke("close_cached_pdf", {
        rid: first.rid,
        document: native.document,
      });
      await rejects(
        invoke("read_cached_pdf_page", {
          rid: first.rid,
          document: native.document,
          number: 1,
        }),
        "closed",
      );
      const reading = doc.readPage(5);
      await Promise.all([rejects(reading, "closed"), doc.close()]);
    } finally {
      await doc.close();
      await doc.close();
    }
    // Local sign-out revokes an independently restored connection to the same account.
    const signout = await openAccountRestConnection(
      `${root}/pdf-second`,
      "b".repeat(26),
    );
    try {
      if ((await signout.signOutOnDevice()) !== "removed")
        throw Error("PDF fixture sign-out");
      await rejects(other.readPage(1), "closed");
    } finally {
      await signout.close();
      await other.close();
    }
  } finally {
    await first.close();
    await second.close();
  }
}
