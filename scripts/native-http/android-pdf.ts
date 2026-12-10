import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { readablePdfFixture } from "./pdf.ts";

// The same instrumentation and signed fixture APK are used on the minimum API and on the ordinary CI device.
export async function checkAndroidPdfService(
  adb: (...args: string[]) => Promise<string>,
  component: string,
) {
  const result = await adb(
    "shell",
    "am",
    "instrument",
    "-w",
    "-r",
    "-e",
    "pdf",
    readablePdfFixture().toString("base64"),
    "-e",
    "omittedPdf",
    readFileSync(
      new URL("./fixtures/omitted-text.pdf", import.meta.url),
    ).toString("base64"),
    "-e",
    "unicodePdf",
    readFileSync(
      new URL("./fixtures/to-unicode.pdf", import.meta.url),
    ).toString("base64"),
    "-e",
    "image",
    readFileSync(
      new URL("./fixtures/attachment-images/thumbnail.png", import.meta.url),
    ).toString("base64"),
    "-e",
    "wideImage",
    readFileSync(
      new URL("./fixtures/attachment-images/wide.png", import.meta.url),
    ).toString("base64"),
    `${component}HttpCheckInstrumentation`,
  );
  assert.match(result, /^INSTRUMENTATION_RESULT: image=PASS\r?$/mu);
  assert.match(result, /^INSTRUMENTATION_RESULT: pdf=PASS\r?$/mu);
  assert.match(result, /^INSTRUMENTATION_CODE: -1\r?$/mu);
  // Inspect only this test build's synthetic canary. The APK is installed
  // fresh and both processes must have probed the same absolute path.
  const evidence = await adb("logcat", "-d", "-s", "UmmkaPdfFixture:I");
  const owner = /: owner (\d+) (\/[^\r\n]+\/pdf-isolation-canary)\r?$/mu.exec(
    evidence,
  );
  const isolated =
    /: isolated (\d+) (\d+) (\/[^\r\n]+\/pdf-isolation-canary)\r?$/mu.exec(
      evidence,
    );
  assert.ok(
    owner && isolated,
    "Expected private-file evidence from both Android UIDs",
  );
  assert.notEqual(owner[1], isolated[1]);
  assert.equal(owner[2], isolated[3]);
  console.log(
    `Isolated PDF reader could not open the owner's verified private file (errno ${isolated[2]}).`,
  );
  const end = Date.now() + 5000;
  for (;;) {
    const services = await adb(
      "shell",
      "dumpsys",
      "activity",
      "services",
      `${component}PdfReaderService`,
    );
    assert.match(services, /ACTIVITY MANAGER SERVICES/u);
    if (!services.includes("ConnectionRecord{")) break;
    assert(
      Date.now() < end,
      "PDF service still holds a binding after closing the last document",
    );
    await delay(40);
  }
  console.log(
    `Isolated PDFium verified on Android API ${(await adb("shell", "getprop", "ro.build.version.sdk")).trim()}.`,
  );
}
