import { invoke } from "@tauri-apps/api/core";
import { waitFor } from "@testing-library/dom";
import { changeZoom } from "../../src/desktop/zoom.ts";
import { CachedPdfError } from "../../src/mattermost/cached-pdf.ts";
import { openAccountRestConnection } from "../../src/mattermost/native-rest.ts";
import { checkVisiblePdfReader } from "./pdf-reader.tsx";
import { withVisibleTestWindow } from "./visible-window.ts";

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

type Connection = Awaited<ReturnType<typeof openAccountRestConnection>>;
type Document = Awaited<ReturnType<Connection["openCachedPdf"]>>;

async function checkRaster(doc: Document) {
  const page = { pageWidth: 200, x: 0, y: 0, width: 200, height: 300 };
  const marks = [
    [40, 30, 255, 0, 0],
    [60, 250, 0, 255, 0],
    [160, 110, 0, 0, 255],
    [170, 240, 255, 0, 255],
    [100, 145, 255, 255, 255],
  ];
  for (const n of [2, 3]) {
    const data = await doc.renderPageRegion(n, page);
    const canvas = document.createElement("canvas");
    canvas.width = page.width;
    canvas.height = page.height;
    const context = canvas.getContext("2d");
    if (!context) throw Error("Missing canvas for PDF raster");
    context.putImageData(new ImageData(data, page.width, page.height), 0, 0);
    const actual = context.getImageData(0, 0, page.width, page.height).data;
    for (const [x, y, r, g, b] of marks) {
      const i = 4 * ((n === 2 ? y : 300 - y) * 200 + (n === 2 ? x : 200 - x));
      if (
        actual[i] !== r ||
        actual[i + 1] !== g ||
        actual[i + 2] !== b ||
        actual[i + 3] !== 255
      )
        throw Error(
          `PDF rotated page ${n} sample at ${x},${y}: ${actual.slice(i, i + 4)}`,
        );
    }
    // Split through the marks on both axes, including the last row and column.
    for (const [x, width] of [
      [0, 60],
      [60, 140],
    ]) {
      for (const [y, height] of [
        [0, 110],
        [110, 190],
      ]) {
        const tile = await doc.renderPageRegion(n, {
          ...page,
          x,
          y,
          width,
          height,
        });
        for (let row = 0; row < height; row++) {
          const offset = 4 * ((y + row) * 200 + x);
          for (let j = 0; j < 4 * width; j++) {
            if (tile[4 * row * width + j] !== data[offset + j])
              throw Error(
                `PDF raster seam page ${n} tile ${x},${y} row ${row} byte ${j}`,
              );
          }
        }
      }
    }
  }
  // At 300%, the same four-pixel window samples red with no full-page allocation.
  const zoom = await doc.renderPageRegion(2, {
    pageWidth: 600,
    x: 119,
    y: 89,
    width: 2,
    height: 2,
  });
  if (zoom.some((value, i) => value !== (i % 4 === 0 || i % 4 === 3 ? 255 : 0)))
    throw Error(`PDF magnification ${zoom}`);
  const edge = await doc.renderPageRegion(3, {
    pageWidth: 6000,
    x: 1000,
    y: 500,
    width: 1024,
    height: 1024,
  });
  if (edge.byteLength !== 4_194_304 || edge[3] !== 255 || edge.at(-1) !== 255)
    throw Error("PDF region did not arrive as a complete 4 MiB image");
  await rejects(doc.renderPageRegion(3, { ...page, y: 1 }), "rasterBounds");
  await rejects(
    doc.renderPageRegion(3, { ...page, pageWidth: 16_777_215 }),
    "rasterBounds",
  );
}

function openPdfAccount(root: string) {
  return openAccountRestConnection(
    `${root}/pdf-first`,
    "Abc01234567890123456789012",
  );
}

export async function checkDoubleDensityPdf(root: string) {
  const account = await openPdfAccount(root);
  try {
    await checkVisiblePdfReader(account, "double-density");
  } finally {
    await account.close();
  }
}

// This WebView is in a fresh process after both authenticated originals were saved.
export async function checkCachedPdf(root: string) {
  const id = "f".repeat(26);
  const first = await openPdfAccount(root);
  const second = await openAccountRestConnection(
    `${root}/pdf-second`,
    "b".repeat(26),
  );
  try {
    const checkScroll = import.meta.env.UMMKA_VISIBLE_PDF_SCROLL === true;
    const checkReader = async () => {
      await checkVisiblePdfReader(first, checkScroll ? "scroll" : "static");
      if (!checkScroll || import.meta.env.UMMKA_PLATFORM !== "darwin") return;
      const width = window.innerWidth;
      try {
        await changeZoom("zoom-in");
        await changeZoom("zoom-in");
        await waitFor(() => {
          if (Math.abs(window.innerWidth - width / 1.25) > 1)
            throw Error(
              "Expected 125% native interface zoom before opening PDF",
            );
        });
        await checkVisiblePdfReader(first, "zoomed");
      } finally {
        await changeZoom("zoom-reset");
        await waitFor(() => {
          if (window.innerWidth !== width)
            throw Error("Native zoom not restored after reading PDF");
        });
      }
    };
    if (checkScroll) await withVisibleTestWindow(checkReader);
    else await checkReader();
    await rejects(first.openCachedPdf("n".repeat(26)), "missing");
    await rejects(first.openCachedPdf("l".repeat(26)), "password");
    await rejects(first.openCachedPdf("b".repeat(26)), "invalid");
    await checkUnicode(first);
    const doc = await first.openCachedPdf(id);
    const other = await second.openCachedPdf(id);
    if (doc.pages !== 5 || other.pages !== 1)
      throw Error("PDF cached account page counts");
    try {
      for (const [number, width, height] of [
        [1, 320, 480],
        [2, 200, 300],
        [3, 200, 300],
        [4, 14000, 200],
        [5, 14000, 200],
      ]) {
        const size = await doc.readPageSize(number);
        if (
          size.number !== number ||
          size.width !== width ||
          size.height !== height ||
          "text" in size
        )
          throw Error(`PDF wrong page size ${JSON.stringify(size)}`);
        if (number !== 4) {
          const page = await doc.readPage(number);
          if (size.width !== page.width || size.height !== page.height)
            throw Error("PDF size and accessible page disagree");
        }
      }
      const textLimitRaster = await doc.renderPageRegion(4, {
        pageWidth: 14000,
        x: 0,
        y: 0,
        width: 2,
        height: 2,
      });
      if (
        textLimitRaster.length !== 16 ||
        textLimitRaster.some((byte) => byte !== 255)
      )
        throw Error("PDF text limit affected the image");
      await rejects(doc.readPageSize(6), "page");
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
      await checkRaster(doc);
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
      const region = { pageWidth: 200, x: 0, y: 0, width: 2, height: 2 };
      const args = { document: native.document, number: 2, region };
      await rejects(
        invoke("render_cached_pdf_region", { ...args, rid: second.rid }),
        "closed",
      );
      await rejects(
        invoke("render_cached_pdf_region", {
          ...args,
          rid: first.rid,
          region: { ...region, width: 1025 },
        }),
        "rasterBounds",
      );
      await rejects(
        invoke("render_cached_pdf_region", {
          ...args,
          rid: first.rid,
          number: 6,
        }),
        "page",
      );
      await rejects(
        invoke("read_cached_pdf_page_size", {
          rid: second.rid,
          document: native.document,
          number: 2,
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
      await rejects(
        invoke("render_cached_pdf_region", { ...args, rid: first.rid }),
        "closed",
      );
      await rejects(
        invoke("read_cached_pdf_page_size", {
          rid: first.rid,
          document: native.document,
          number: 2,
        }),
        "closed",
      );
      const size = doc.readPageSize(4);
      const reading = doc.readPage(5);
      const rendering = doc.renderPageRegion(2, region);
      await Promise.all([
        rejects(size, "closed"),
        rejects(reading, "closed"),
        rejects(rendering, "closed"),
        doc.close(),
      ]);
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
      await rejects(other.readPageSize(1), "closed");
      await rejects(
        other.renderPageRegion(1, {
          pageWidth: 20,
          x: 0,
          y: 0,
          width: 2,
          height: 2,
        }),
        "closed",
      );
    } finally {
      await signout.close();
      await other.close();
    }
  } finally {
    await first.close();
    await second.close();
  }
}
