import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { targetPlatform } from "../build-platform";
import { PdfPages } from "./PdfPages.tsx";
import { PdfSurface } from "./PdfSurface.tsx";
import { type PdfDocument, pageLayout } from "./pdf-layout.ts";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
test("closing a file with an outstanding tile releases its surface; the new file waits and the old pixels never paint", async () => {
  const output = {
    clearRect: vi.fn(),
    putImageData: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    drawImage: vi.fn(),
  };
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

function heldTile() {
  let resolve!: (data: Uint8ClampedArray<ArrayBuffer>) => void;
  const promise = new Promise<Uint8ClampedArray<ArrayBuffer>>((done) => {
    resolve = done;
  });
  return { resolve, promise };
}

function fixture() {
  const output = {
    clearRect: vi.fn(),
    putImageData: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    drawImage: vi.fn(),
  };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    () => output as unknown as CanvasRenderingContext2D,
  );
  vi.stubGlobal(
    "ImageData",
    class {
      constructor(readonly data: Uint8ClampedArray) {}
    },
  );
  vi.stubGlobal("devicePixelRatio", 2);
  const sizes = new Map(
    Array.from({ length: 10 }, (_, i) => [
      i + 1,
      { number: i + 1, width: 16, height: 9 },
    ]),
  );
  const layout = pageLayout(10, 1, sizes, 1480, 756, 1.5);
  const fail = vi.fn(),
    onPresent = vi.fn();
  const renderPageRegion = vi.fn<PdfDocument["renderPageRegion"]>(
    async () => new Uint8ClampedArray(4),
  );
  const doc = {
    pages: 10,
    close: vi.fn(),
    readPage: vi.fn(),
    readPageSize: vi.fn(),
    renderPageRegion,
  };
  function at(page: number, delta = 0) {
    return (
      <PdfSurface
        document={doc}
        layout={layout}
        viewport={{
          x: 0,
          y: layout.papers[page - 1].top - layout.topInset + delta,
          width: 1480,
          height: 756,
        }}
        fail={fail}
        onPresent={onPresent}
      />
    );
  }
  return { at, doc, output, renderPageRegion, fail, onPresent };
}

test("a cold jump leaves the last frame intact until both new sheets are ready", async () => {
  const { at, output, renderPageRegion, fail, onPresent } = fixture();
  const ui = render(at(1));
  await act(async () => {});
  expect(onPresent).toHaveBeenCalledOnce();
  const held = heldTile();
  renderPageRegion.mockImplementation(async (n) =>
    n === 8 ? held.promise : new Uint8ClampedArray(4),
  );
  output.clearRect.mockClear();
  output.drawImage.mockClear();
  ui.rerender(at(7));
  await act(async () => {});
  expect(renderPageRegion.mock.calls.at(-1)?.[0]).toBe(8);
  expect(output.clearRect).not.toHaveBeenCalled();
  expect(output.drawImage).not.toHaveBeenCalled();
  await act(async () => held.resolve(new Uint8ClampedArray(4)));
  expect(output.clearRect).toHaveBeenCalledOnce();
  expect(output.drawImage).toHaveBeenCalledTimes(2);
  expect(onPresent).toHaveBeenCalledTimes(2);
  expect(fail).not.toHaveBeenCalled();
});

test("cached sheets cover scrolling and a reverse jump synchronously during an outstanding sharp render", async () => {
  const { at, output, renderPageRegion, fail } = fixture();
  const ui = render(at(3));
  await act(async () => {});
  const canvas = ui.container.querySelector("canvas");
  const held = heldTile();
  renderPageRegion.mockImplementationOnce(() => held.promise);
  ui.rerender(at(3, 8));
  await act(async () => {});
  const count = renderPageRegion.mock.calls.length;
  output.drawImage.mockClear();
  ui.rerender(at(2));
  expect(output.drawImage.mock.calls[0][0]).toBe(canvas);
  const previews = output.drawImage.mock.calls.slice(1).map((call) => call[0]);
  expect(previews).toHaveLength(2);
  expect(renderPageRegion).toHaveBeenCalledTimes(count);
  ui.unmount();
  expect(
    previews.every((image) => image.width === 0 && image.height === 0),
  ).toBe(true);
  await act(async () => held.resolve(new Uint8ClampedArray(4)));
  expect(fail).not.toHaveBeenCalled();
});

test("a speculative failure is retried and reported only on entering the page", async () => {
  const { at, renderPageRegion, fail, onPresent } = fixture();
  renderPageRegion.mockImplementation(async (n) => {
    if (n === 2) throw Error("unreadable");
    return new Uint8ClampedArray(4);
  });
  const ui = render(at(3));
  await act(async () => {});
  expect(onPresent).toHaveBeenCalledOnce();
  expect(fail).not.toHaveBeenCalled();
  for (const y of [8, 16, 24]) {
    ui.rerender(at(3, y));
    await act(async () => {});
  }
  expect(renderPageRegion.mock.calls.filter(([n]) => n === 2)).toHaveLength(1);
  ui.rerender(at(2));
  await act(async () => {});
  expect(fail).toHaveBeenCalledWith(Error("unreadable"));
  expect(renderPageRegion.mock.calls.filter(([n]) => n === 2)).toHaveLength(2);
});

test("an in-flight preview survives scrolling within its page, but a stale sharp tile does not", async () => {
  const { at, output, renderPageRegion, onPresent, fail } = fixture();
  const preview = heldTile(),
    sharp = heldTile();
  renderPageRegion
    .mockImplementationOnce(() => preview.promise)
    .mockResolvedValueOnce(new Uint8ClampedArray(4))
    .mockImplementationOnce(() => sharp.promise);
  const ui = render(at(1));
  await act(async () => {});
  ui.rerender(at(1, 20));
  await act(async () => preview.resolve(new Uint8ClampedArray(4)));
  expect(renderPageRegion.mock.calls.map(([n, r]) => [n, r.pageWidth])).toEqual(
    [
      [1, 512],
      [2, 512],
      [1, 1980],
    ],
  );
  expect(output.drawImage).toHaveBeenCalledTimes(2);
  expect(onPresent).toHaveBeenCalledOnce();
  ui.rerender(at(1, 35));
  output.putImageData.mockClear();
  const stale = new Uint8ClampedArray(4).fill(123);
  await act(async () => sharp.resolve(stale));
  expect(output.putImageData).toHaveBeenCalled();
  expect(
    output.putImageData.mock.calls.some(([image]) => image.data === stale),
  ).toBe(false);
  expect(onPresent).toHaveBeenCalledTimes(2);
  expect(fail).not.toHaveBeenCalled();
});

test("End recenters a long document without clearing the last frame before the target arrives", async () => {
  const { output, renderPageRegion, fail } = fixture();
  const doc = {
    pages: 250,
    close: vi.fn(),
    readPage: vi.fn(),
    readPageSize: vi.fn(),
    renderPageRegion,
  };
  const sizes = new Map([
    [1, { number: 1, width: 16, height: 3000 }],
    [249, { number: 249, width: 16, height: 9 }],
    [250, { number: 250, width: 16, height: 9 }],
  ]);
  const start = pageLayout(250, 1, sizes, 950, 680, 1.5);
  const end = pageLayout(250, 250, sizes, 950, 680, 1.5);
  const deep = 110000;
  expect(deep).toBeGreaterThan(end.height);
  function at(layout: typeof start, y: number) {
    return (
      <PdfSurface
        document={doc}
        layout={layout}
        viewport={{ x: 40, y, width: 950, height: 680 }}
        fail={fail}
      />
    );
  }
  const ui = render(at(start, deep));
  await act(async () => {});
  expect(output.drawImage).toHaveBeenCalled();
  output.clearRect.mockClear();
  output.drawImage.mockClear();
  const target = heldTile();
  renderPageRegion.mockImplementation(async (n) =>
    n === 250 ? target.promise : new Uint8ClampedArray(4),
  );
  ui.rerender(at(end, deep));
  ui.rerender(at(end, end.height - 680));
  await act(async () => {});
  expect(renderPageRegion.mock.calls.at(-1)?.[0]).toBe(250);
  expect(output.clearRect).not.toHaveBeenCalled();
  expect(output.drawImage).not.toHaveBeenCalled();
  await act(async () => target.resolve(new Uint8ClampedArray(4)));
  expect(output.drawImage).toHaveBeenCalledTimes(2);
  expect(fail).not.toHaveBeenCalled();
});

test("one pixel in either direction reuses previews across the mobile budget boundary", async () => {
  const { doc, output, renderPageRegion, fail } = fixture();
  vi.stubGlobal("devicePixelRatio", 3);
  const sizes = new Map(
    Array.from({ length: 30 }, (_, i) => [
      i + 1,
      { number: i + 1, width: 16, height: 9 },
    ]),
  );
  const layout = pageLayout(30, 1, sizes, 320, 740, 0.5);
  const at = (y: number) => (
    <PdfSurface
      document={doc}
      layout={layout}
      viewport={{ x: 0, y, width: 320, height: 740 }}
      fail={fail}
    />
  );
  const ui = render(at(80));
  await act(async () => {});
  const held = heldTile();
  renderPageRegion.mockClear().mockImplementationOnce(() => held.promise);
  const canvas = ui.container.querySelector("canvas");
  for (const y of [81, 80]) {
    output.drawImage.mockClear();
    ui.rerender(at(y));
    expect(output.drawImage.mock.calls[0]?.[0]).toBe(canvas);
    expect(output.drawImage.mock.calls.length).toBeGreaterThan(1);
    await act(async () => {});
    expect(renderPageRegion).toHaveBeenCalledTimes(1);
  }
  expect(renderPageRegion.mock.calls[0][1].pageWidth).toBe(456);
  await act(async () => held.resolve(new Uint8ClampedArray(4)));
  expect(fail).not.toHaveBeenCalled();
});

test("continuous scrolling prepares the next sheet before another slow sharp request", async () => {
  const { at, renderPageRegion, output, fail } = fixture();
  const ui = render(at(1));
  await act(async () => {});
  const first = heldTile(),
    second = heldTile();
  renderPageRegion
    .mockClear()
    .mockImplementationOnce(() => first.promise)
    .mockImplementation(async (_, region) =>
      region.pageWidth === 1980 ? second.promise : new Uint8ClampedArray(4),
    );
  ui.rerender(at(1, 8));
  await act(async () => {});
  for (let y = 16; y <= 256; y += 8) ui.rerender(at(1, y));
  await act(async () => first.resolve(new Uint8ClampedArray(4)));
  expect(renderPageRegion.mock.calls[1]).toEqual([
    4,
    expect.objectContaining({ pageWidth: 512 }),
  ]);
  for (let y = 264; y <= 976; y += 8) ui.rerender(at(1, y));
  output.drawImage.mockClear();
  ui.rerender(at(1, 984));
  expect(output.drawImage.mock.calls.length).toBeGreaterThan(1);
  ui.unmount();
  await act(async () => second.resolve(new Uint8ClampedArray(4)));
  expect(fail).not.toHaveBeenCalled();
});

test("End never commits cached pages at the old offset while the last page is blocked", async () => {
  const { doc, renderPageRegion, output, fail } = fixture();
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(320);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(180);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  const size = (number: number) => ({ number, width: 16, height: 9 });
  const target = heldTile();
  renderPageRegion.mockImplementation(async (n) =>
    n === 26 ? target.promise : new Uint8ClampedArray(4),
  );
  const ui = render(
    <PdfPages
      document={{
        ...doc,
        pages: 26,
        readPageSize: async (n) => size(n),
        readPage: async (n) => ({ ...size(n), text: "Page" }),
      }}
      fileId="plan"
      name="plan.pdf"
      language="en"
      fail={fail}
      places={new Map()}
    />,
  );
  await act(async () => {});
  expect(renderPageRegion.mock.calls.some(([n]) => n === 2)).toBe(true);
  output.drawImage.mockClear();
  output.clearRect.mockClear();
  fireEvent.keyDown(ui.getByRole("document"), { key: "End" });
  await act(async () => {});
  try {
    expect(renderPageRegion.mock.calls.at(-1)?.[0]).toBe(26);
    expect(output.drawImage).not.toHaveBeenCalled();
    expect(output.clearRect).not.toHaveBeenCalled();
  } finally {
    await act(async () => target.resolve(new Uint8ClampedArray(4)));
  }
  expect(output.drawImage).toHaveBeenCalled();
  expect(fail).not.toHaveBeenCalled();
});

test("Retina slides present sharp pixels directly until a zoom step exceeds the raster budget", async () => {
  const { doc, fail, renderPageRegion } = fixture();
  const width = 1479,
    height = 757;
  const sizes = new Map(
    Array.from(
      { length: 10 },
      (_, i) => [i + 1, { number: i + 1, width: 960, height: 540 }] as const,
    ),
  );
  function slide(zoom: number) {
    const layout = pageLayout(doc.pages, 1, sizes, width, height, zoom);
    return (
      <PdfSurface
        document={doc}
        layout={layout}
        viewport={{ width, height, x: 0, y: layout.papers[2].top - 26.5 }}
        fail={fail}
      />
    );
  }
  const ui = render(slide(1));
  const canvas = ui.container.querySelector("canvas");
  for (const [zoom, ratio, exact] of [
    [1, 2, true],
    [1.5, 2, true],
    [2, 2, false],
    [1, 1.5, false],
    [1, 2, true],
  ] as const) {
    vi.stubGlobal("devicePixelRatio", ratio);
    renderPageRegion.mockClear();
    ui.rerender(slide(zoom));
    await act(async () => {});
    expect(canvas?.style.imageRendering).toBe(
      exact && targetPlatform !== "linux" ? "pixelated" : "",
    );
    if (exact) {
      expect(canvas?.width).toBe(660 * zoom * ratio);
      expect(canvas?.height).toBe(height * ratio);
      expect(
        renderPageRegion.mock.calls.some(
          ([page, r]) => page === 3 && r.pageWidth === canvas?.width,
        ),
      ).toBe(true);
    }
  }
  expect(fail).not.toHaveBeenCalled();
});

test("moving a stationary PDF between displays re-arms the density query and retires its old filter immediately", async () => {
  const { at, renderPageRegion, fail } = fixture();
  const queries = new Map<string, EventTarget>();
  vi.stubGlobal("matchMedia", (media: string) => {
    const query = queries.get(media) ?? new EventTarget();
    queries.set(media, query);
    return query;
  });
  const ui = render(at(2));
  await act(async () => {});
  const canvas = ui.container.querySelector("canvas");
  expect(canvas?.width).toBe(1980);
  const held = heldTile();
  renderPageRegion.mockImplementationOnce(() => held.promise);
  function move(previous: number, next: number) {
    vi.stubGlobal("devicePixelRatio", next);
    act(() => {
      queries
        .get(`(resolution: ${previous}dppx)`)
        ?.dispatchEvent(new Event("change"));
    });
  }
  try {
    move(2, 1.5);
    expect(canvas?.style.imageRendering).toBe("");
  } finally {
    await act(async () => held.resolve(new Uint8ClampedArray(4)));
  }
  expect(canvas?.width).toBe(1485);
  move(1.5, 2);
  await act(async () => {});
  expect(canvas?.width).toBe(1980);
  expect(canvas?.style.imageRendering).toBe(
    targetPlatform === "linux" ? "" : "pixelated",
  );
  ui.unmount();
  expect(queries.get("(resolution: 2dppx)")).toBeDefined();
  const queryCount = queries.size;
  move(2, 3);
  expect(queries.size).toBe(queryCount);
  expect(fail).not.toHaveBeenCalled();
});

test.each([
  { percent: 125, reportedZoom: 1, density: 1.25 },
  { percent: 125, reportedZoom: 1.25, density: 1.25 },
  ...(targetPlatform === "linux"
    ? [
        // GTK at 120 font dpi, before and after WebKit included page zoom in DPR.
        { percent: 80, reportedZoom: 1, density: 1 },
        { percent: 100, reportedZoom: 1, density: 1 },
        { percent: 100, reportedZoom: 1.25, density: 1.25 },
        { percent: 125, reportedZoom: 1.5625, density: 1.5625 },
      ]
    : []),
])(
  "stationary WebKit monitor change at $percent% interface zoom and $reportedZoom reported zoom",
  async ({ percent, reportedZoom, density }) => {
    const { doc, fail } = fixture();
    const zoom = await import("../desktop/zoom.ts");
    vi.spyOn(zoom, "currentZoom").mockReturnValue({
      percent,
      saved: true,
    });
    const queries = new Map<string, EventTarget>();
    let screenScale = 2;
    vi.stubGlobal("matchMedia", (media: string) => {
      const minimum = media.match(/^\(min-resolution: (\d+)dppx\)$/);
      if (minimum) return { matches: screenScale >= Number(minimum[1]) };
      const existing = queries.get(media);
      if (existing) return existing;
      const query = Object.assign(new EventTarget(), {
        matches: media === `(resolution: ${screenScale}dppx)`,
      });
      if (query.matches) queries.set(media, query);
      return query;
    });
    const ratio = () => screenScale * reportedZoom;
    vi.stubGlobal("devicePixelRatio", ratio());
    const layout = pageLayout(
      1,
      1,
      new Map([[1, { number: 1, width: 16, height: 9 }]]),
      900,
      400,
      1,
    );
    const ui = render(
      <PdfSurface
        document={doc}
        fail={fail}
        viewport={{ x: 0, y: 0, width: 900, height: 400 }}
        layout={layout}
      />,
    );
    await act(async () => {});
    const canvas = ui.container.querySelector("canvas");
    expect(canvas?.style.imageRendering).toBe("");
    expect(canvas?.width).toBe(Math.floor(1320 * density));
    screenScale = 1;
    vi.stubGlobal("devicePixelRatio", ratio());
    await act(async () => {
      queries.get("(resolution: 2dppx)")?.dispatchEvent(new Event("change"));
    });
    expect(canvas?.width).toBe(Math.floor(660 * density));
    expect(canvas?.style.imageRendering).toBe("");
    expect(fail).not.toHaveBeenCalled();
  },
);
