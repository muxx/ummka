import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { PdfSurface } from "./PdfSurface.tsx";
import { type PdfDocument, pageLayout } from "./pdf-layout.ts";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
test("closing a file with an outstanding tile releases its surface; the new file waits and the old pixels never paint", async () => {
  const output = { clearRect: vi.fn(), putImageData: vi.fn() };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    () => output as unknown as CanvasRenderingContext2D,
  );
  vi.stubGlobal(
    "ImageData",
    class {
      constructor(
        readonly data: Uint8ClampedArray,
        readonly width: number,
        readonly height: number,
      ) {}
    },
  );
  const size = { number: 1, width: 120, height: 120 },
    layout = pageLayout(1, 1, new Map([[1, size]]), 160, 180, 1);
  const viewport = { x: 0, y: 0, width: 160, height: 180 },
    fail = vi.fn();
  let release!: (v: Uint8ClampedArray<ArrayBuffer>) => void;
  const doc = {
    pages: 1,
    close: vi.fn(),
    readPage: vi.fn(),
    readPageSize: vi.fn(),
    renderPageRegion: vi
      .fn<PdfDocument["renderPageRegion"]>()
      .mockImplementation(
        () =>
          new Promise((done) => {
            release = done;
          }),
      ),
  };
  const second = {
    ...doc,
    renderPageRegion: vi
      .fn<PdfDocument["renderPageRegion"]>()
      .mockImplementation(async (_n, r) =>
        new Uint8ClampedArray(r.width * r.height * 4).fill(2),
      ),
  };
  const ui = render(
    <PdfSurface
      document={doc}
      layout={layout}
      viewport={viewport}
      fail={fail}
    />,
  );
  await waitFor(() => expect(doc.renderPageRegion).toHaveBeenCalledOnce());
  const first = ui.container.querySelector("canvas");
  ui.unmount();
  expect(first?.width).toBe(0);
  render(
    <PdfSurface
      document={second}
      layout={layout}
      viewport={viewport}
      fail={fail}
    />,
  );
  await act(async () => {});
  expect(second.renderPageRegion).not.toHaveBeenCalled();
  const r = doc.renderPageRegion.mock.calls[0][1];
  await act(async () =>
    release(new Uint8ClampedArray(r.width * r.height * 4).fill(1)),
  );
  await waitFor(() => expect(output.putImageData).toHaveBeenCalledOnce());
  expect(output.putImageData.mock.calls[0][0].data[0]).toBe(2);
  expect(fail).not.toHaveBeenCalled();
});
