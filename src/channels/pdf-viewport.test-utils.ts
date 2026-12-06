import { onTestFinished, vi } from "vitest";
import type { PdfDocument } from "./pdf-layout.ts";

// jsdom has neither a sized scroll region nor a canvas backing store.
export function pdfViewportFixture(): PdfDocument {
  const size = (n: number) => ({ number: n, width: 120, height: 160 });
  const width = vi
    .spyOn(Element.prototype, "clientWidth", "get")
    .mockImplementation(function (this: Element) {
      return this.classList.contains("pdf-scroll") ? 144 : 0;
    });
  const height = vi
    .spyOn(Element.prototype, "clientHeight", "get")
    .mockImplementation(function (this: Element) {
      return this.classList.contains("pdf-scroll") ? 180 : 0;
    });
  const canvas = vi
    .spyOn(HTMLCanvasElement.prototype, "getContext")
    .mockImplementation(
      () =>
        ({
          clearRect: vi.fn(),
          putImageData: vi.fn(),
          save: vi.fn(),
          restore: vi.fn(),
          drawImage: vi.fn(),
        }) as unknown as CanvasRenderingContext2D,
    );
  vi.stubGlobal("ImageData", class {});
  onTestFinished(() => {
    width.mockRestore();
    height.mockRestore();
    canvas.mockRestore();
    vi.unstubAllGlobals();
  });
  return {
    pages: 1,
    readPageSize: async (n) => size(n),
    readPage: async (n) => ({ ...size(n), text: "Sample" }),
    renderPageRegion: async (_n, region) =>
      new Uint8ClampedArray(region.width * region.height * 4),
    close: vi.fn().mockResolvedValue(undefined),
  };
}
