import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { deflateSync } from "node:zlib";

function pdf(pages: { bounds: string; content: string }[]) {
  const objects = [
    Buffer.from("<< /Type /Catalog /Pages 2 0 R >>"),
    Buffer.from(
      `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, index) => `${4 + 2 * index} 0 R`).join(" ")}] >>`,
    ),
    Buffer.from("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"),
  ];
  for (const page of pages) {
    const compressed = deflateSync(page.content);
    objects.push(
      Buffer.from(
        `<< /Type /Page /Parent 2 0 R ${page.bounds} /Resources << /Font << /F 3 0 R >> >> /Contents ${objects.length + 2} 0 R >>`,
      ),
      Buffer.concat([
        Buffer.from(
          `<< /Length ${compressed.length} /Filter /FlateDecode >>\nstream\n`,
        ),
        compressed,
        Buffer.from("\nendstream"),
      ]),
    );
  }
  const parts = [Buffer.from("%PDF-1.4\n")];
  let position = parts[0].length;
  const offsets = ["0000000000 65535 f "];
  for (const [index, object] of objects.entries()) {
    const record = Buffer.concat([
      Buffer.from(`${index + 1} 0 obj\n`),
      object,
      Buffer.from("\nendobj\n"),
    ]);
    offsets.push(`${String(position).padStart(10, "0")} 00000 n `);
    parts.push(record);
    position += record.length;
  }
  parts.push(
    Buffer.from(
      `xref\n0 ${offsets.length}\n${offsets.join("\n")}\ntrailer\n<< /Root 1 0 R /Size ${offsets.length} >>\nstartxref\n${position}\n%%EOF\n`,
    ),
  );
  return Buffer.concat(parts);
}

function textPage(text: string) {
  return {
    bounds: "/MediaBox [0 0 320 480]",
    content: `BT /F 12 Tf 20 60 Td (${text}) Tj ET`,
  };
}

function limitPage(length: number) {
  // Keep every glyph inside the page. Each PDF string is small enough for both readers.
  const chunks = "x".repeat(length).match(/.{1,1024}/gu) ?? [];
  return {
    bounds: "/MediaBox [0 0 14000 200]",
    content: `BT /F 0.25 Tf 5 60 Td ${chunks.map((chunk) => `(${chunk}) Tj`).join("\n")} ET`,
  };
}

export function readablePdfFixture() {
  // Four asymmetrically placed markers inside a CropBox with a nonzero origin.
  const crop = "/MediaBox [0 0 500 400] /CropBox [10 20 310 220]";
  const marks = [
    "1 0 0 rg 35 55 10 10 re f",
    "0 1 0 rg 255 75 10 10 re f",
    "0 0 1 rg 115 175 10 10 re f",
    "1 0 1 rg 245 185 10 10 re f",
  ].join("\n");
  return pdf([
    textPage("Polar page one"),
    {
      bounds: `${crop} /Rotate 90`,
      content: `${textPage("Polar page two").content}\n${marks}`,
    },
    { bounds: `${crop} /Rotate 270`, content: marks },
    limitPage(65537),
    limitPage(65536),
  ]);
}

export function pdfFixture() {
  const primary = readablePdfFixture();
  const other = pdf([textPage("Separate account")]);
  const locked = readFileSync(
    new URL("./fixtures/locked.pdf", import.meta.url),
  );
  // ToUnicode maps 42 to the surrogate pair D834 DD1E and 43 to Cyrillic Я.
  const unicode = readFileSync(
    new URL("./fixtures/to-unicode.pdf", import.meta.url),
  );
  const paths = new Map([
    [`/pdf-first/api/v4/files/${"f".repeat(26)}`, primary],
    [`/pdf-first/api/v4/files/${"l".repeat(26)}`, locked],
    [`/pdf-first/api/v4/files/${"b".repeat(26)}`, Buffer.from("not a PDF")],
    [`/pdf-first/api/v4/files/${"u".repeat(26)}`, unicode],
    [
      `/pdf-first/api/v4/files/${"s".repeat(26)}`,
      pdf([
        {
          bounds: "/MediaBox [0 0 200 300]",
          content: "0 0 1 rg 0 0 200 300 re f",
        },
      ]),
    ],
    [`/pdf-second/api/v4/files/${"f".repeat(26)}`, other],
  ]);
  const received: string[] = [];
  return {
    handle(req: IncomingMessage, res: ServerResponse) {
      const url = req.url ?? "";
      const scope = url.split("/")[1];
      if (scope !== "pdf-first" && scope !== "pdf-second") return false;
      assert.equal(req.method, "GET");
      assert.equal(req.headers.authorization, `Bearer fixture-${scope}`);
      received.push(url);
      if (url === `/${scope}/api/v4/config/client?format=old`) {
        res.setHeader("Content-Type", "application/json");
        res.end('{"EnableMobileFileDownload":"true"}');
      } else {
        const file = paths.get(url);
        assert(file, "unexpected request while reading a locally cached PDF");
        res.setHeader("Content-Type", "application/pdf");
        res.end(file);
      }
      return true;
    },
    verify(platform: "macos" | "android") {
      const expected = Array.from(paths.keys()).flatMap((path) =>
        platform === "android"
          ? [`/${path.split("/")[1]}/api/v4/config/client?format=old`, path]
          : [path],
      );
      assert.deepEqual(
        received,
        expected,
        "Only the original seed fetches may use HTTP",
      );
    },
  };
}
