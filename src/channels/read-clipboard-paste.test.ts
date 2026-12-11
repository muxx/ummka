import { afterEach, expect, test, vi } from "vitest";
import { readClipboardPaste } from "./read-clipboard-paste.ts";

afterEach(() => vi.unstubAllGlobals());

function clipboard(items: Record<string, Blob>[]) {
  const sources = items.map((formats) => ({
    types: Object.keys(formats),
    getType: vi.fn(async (type: string) => formats[type]),
  }));
  vi.stubGlobal("navigator", { clipboard: { read: async () => sources } });
  return sources;
}

test("a caption takes precedence even when another clipboard item carries an image", async () => {
  const [image] = clipboard([
    { "image/png": new Blob(["png"]) },
    { "text/plain": new Blob(["Caption"]) },
  ]);
  const result = await readClipboardPaste();
  expect(result.getData?.("text/plain")).toBe("Caption");
  expect(image.getType).not.toHaveBeenCalled();
});

test("chooses one image representation per item and retains a supplied filename", async () => {
  const named = new File(["photo"], "Фото.png", { type: "image/png" });
  const [first] = clipboard([
    { "image/png": named, "image/jpeg": new Blob(["alternative"]) },
    { "image/png": new Blob(["second"], { type: "image/png" }) },
  ]);
  const { images } = await readClipboardPaste();
  expect(images?.[0]).toBe(named);
  expect(images?.map((file) => file.size)).toEqual([5, 6]);
  expect(first.getType).toHaveBeenCalledExactlyOnceWith("image/png");
});

test("retains the captured caption if the clipboard owner stops serving HTML", async () => {
  const [, html] = clipboard([
    { "text/plain": new Blob(["Caption"]) },
    { "text/html": new Blob(["<b>Caption</b>"]) },
  ]);
  html.getType.mockRejectedValueOnce(
    new DOMException("Unavailable", "NotAllowedError"),
  );
  const result = await readClipboardPaste();
  expect(result.getData?.("text/plain")).toBe("Caption");
  expect(result.getData?.("text/html")).toBe("");
});
