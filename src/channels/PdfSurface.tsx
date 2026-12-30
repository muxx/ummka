import {
  memo,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import { targetPlatform } from "../build-platform";
import { currentZoom, subscribeZoom } from "../desktop/zoom.ts";
import { CachedPdfError } from "../mattermost/cached-pdf.ts";
import {
  type PageLayout,
  type PdfDocument,
  type PdfFrame,
  previewStrips,
  viewportTiles,
} from "./pdf-layout.ts";

type Props = {
  onPresent?: () => void;
  document: PdfDocument;
  layout: PageLayout;
  positioning?: boolean;
  viewport: { x: number; y: number; width: number; height: number };
  fail: (error: unknown) => void;
};
type Frame = Props & {
  plan: PdfFrame;
  density: number;
  moving: boolean;
  strips: ReturnType<typeof previewStrips>;
};
type Strip = Frame["strips"][number];

function resolution(scale: number) {
  // Undo the floating point rounding in WebKit's zoomed devicePixelRatio.
  return window.matchMedia?.(`(resolution: ${Number(scale.toFixed(5))}dppx)`);
}

const reportedDensity = () => window.devicePixelRatio || 1;

function display(ratio: number, zoom: number) {
  // WKWebView reports the screen scale in resolution queries. Sonoma
  // returns that same scale in DPR, newer versions already include page zoom.
  const query = resolution(ratio);
  if (zoom !== 1 && query && !query.matches)
    return { query: resolution(ratio / zoom), density: ratio };
  // On GTK the system scale can cancel app zoom (125% × 80%). In
  // that ambiguous case keep at least the reported backing density.
  const factor = targetPlatform === "linux" ? Math.max(1, zoom) : zoom;
  return { query, density: ratio * factor };
}

// A monitor change can leave both the CSS viewport and scroll offset intact.
// Each query only reports crossing its own density, so replace it on change.
function watchDensity(notify: () => void) {
  function listen() {
    let { query } = display(reportedDensity(), currentZoom().percent / 100);
    // GTK adds its own font-DPI zoom. If neither DPR nor DPR / app zoom
    // matches, use GDK's integer monitor scale for the change listener.
    if (targetPlatform === "linux" && query?.matches === false) {
      let scale = 1;
      while (window.matchMedia(`(min-resolution: ${scale + 1}dppx)`).matches)
        scale++;
      query = resolution(scale);
    }
    if (query?.addEventListener) {
      query.addEventListener("change", changed);
      return () => query.removeEventListener("change", changed);
    }
    query?.addListener?.(changed);
    return () => query?.removeListener?.(changed);
  }
  function changed() {
    stop();
    stop = listen();
    notify();
  }
  let stop = listen();
  const unsubscribe = subscribeZoom(changed);
  return () => {
    stop();
    unsubscribe();
  };
}

// Learning a neighbour's size creates a new layout, but often leaves every
// visible sheet in place. Never copy across a zoom or a recentered window.
function sameGeometry(previous: Frame, next: Frame) {
  if (previous.plan.scale !== next.plan.scale) return false;
  const before = previous.layout,
    after = next.layout;
  if (before === after) return true;
  if (before.paperWidth !== after.paperWidth || before.left !== after.left)
    return false;
  return previous.plan.tiles.every(
    ({ number }) =>
      before.papers.find((p) => p.number === number)?.top ===
      after.papers.find((p) => p.number === number)?.top,
  );
}

function shiftPixels(
  context: CanvasRenderingContext2D,
  canvas: HTMLCanvasElement,
  x: number,
  y: number,
) {
  if (!x && !y) return;
  const width = canvas.width - Math.abs(x);
  const height = canvas.height - Math.abs(y);
  if (width <= 0 || height <= 0) {
    context.clearRect(0, 0, canvas.width, canvas.height);
    return;
  }
  // Clear only uncovered pixels. The caller fills them before the browser paints.
  context.save();
  context.globalCompositeOperation = "copy";
  context.drawImage(
    canvas,
    Math.max(0, -x),
    Math.max(0, -y),
    width,
    height,
    Math.max(0, x),
    Math.max(0, y),
    width,
    height,
  );
  context.restore();
}

// An old native render can outlive its dialog. Keep only one outstanding RGBA buffer in this WebView.
let painting = Promise.resolve();

function release(canvas: HTMLCanvasElement) {
  canvas.width = canvas.height = 0;
}

function contextOf(canvas: HTMLCanvasElement) {
  const context = canvas.getContext("2d");
  if (!context) throw Error("Canvas unavailable");
  return context;
}

function reader(element: HTMLCanvasElement, doc: PdfDocument) {
  // A null entry suppresses repeated speculative failures only while the
  // strip is nearby. A visible strip must always have real pixels.
  const cache = new Map<string, HTMLCanvasElement | null>();
  let next: Frame | null = null;
  let shown: Frame | null = null;
  let working = false;

  // Commit a complete viewport in one task. Only the newly exposed area
  // needs previews; keep sharp pixels where the previous frame overlaps.
  function present(frame: Frame) {
    const { plan, strips } = frame;
    if (strips.some((s) => !s.distance && !cache.get(s.key))) return false;
    const {
      canvasWidth,
      canvasHeight,
      scale,
      originX,
      originY,
      offset,
      pageWidth,
    } = plan;
    if (element.width !== canvasWidth || element.height !== canvasHeight) {
      element.width = 0;
      element.height = canvasHeight;
      element.width = canvasWidth;
      shown = null;
    }
    element.style.width = `${canvasWidth / scale}px`;
    element.style.height = `${canvasHeight / scale}px`;
    element.style.left = `${offset}px`;
    // WebKit can filter an already sharp 2× raster through a half-size
    // image. Skip interpolation only for a one-to-one device pixel mapping.
    // Older WebKitGTK exposes neither its font-DPI zoom nor the final mapping.
    element.style.imageRendering =
      targetPlatform !== "linux" &&
      Number.isInteger(scale) &&
      scale === frame.density
        ? "pixelated"
        : "";
    const context = contextOf(element);
    if (shown && sameGeometry(shown, frame)) {
      shiftPixels(
        context,
        element,
        shown.plan.originX - originX,
        shown.plan.originY - originY,
      );
    } else {
      context.clearRect(0, 0, canvasWidth, canvasHeight);
    }
    context.save();
    context.globalCompositeOperation = "destination-over";
    for (const strip of strips) {
      const image = cache.get(strip.key);
      if (image && !strip.distance)
        context.drawImage(
          image,
          strip.left,
          strip.top,
          pageWidth,
          strip.height,
        );
    }
    context.restore();
    shown = frame;
    frame.onPresent?.();
    return true;
  }

  async function prepare(strip: Strip) {
    const { number, region, key } = strip;
    const rgba = await doc.renderPageRegion(number, region);
    // A moved viewport can still need the very same strip.
    if (!next?.strips.some((s) => s.key === key)) return;
    const image = document.createElement("canvas");
    image.width = region.width;
    image.height = region.height;
    contextOf(image).putImageData(
      new ImageData(rgba, region.width, region.height),
      0,
      0,
    );
    cache.set(key, image);
  }

  async function prefetch(strip: Strip) {
    try {
      await prepare(strip);
    } catch (error) {
      // Retry an off-screen failure only if the strip becomes visible.
      if (error instanceof CachedPdfError && error.reason === "closed")
        throw error;
      if (next?.strips.some((s) => s.key === strip.key))
        cache.set(strip.key, null);
    }
  }

  async function paint() {
    try {
      while (next) {
        const frame: Frame = next;
        try {
          for (const strip of frame.strips) {
            if (next !== frame || strip.distance) break;
            if (!cache.get(strip.key)) await prepare(strip);
          }
          if (next !== frame) continue;
          if (shown !== frame && !present(frame))
            throw Error("Missing PDF preview");
          // A slow sharp tile can miss every scroll frame. Give the closest
          // uncached neighbour a turn first, without delaying a cold open.
          const nearby = frame.strips.filter(
            (s) => s.distance && !cache.has(s.key),
          );
          if (frame.moving && nearby.length) {
            await prefetch(nearby[0]);
            if (next !== frame) continue;
          }
          if (frame.strips[0]?.region.width !== frame.plan.pageWidth) {
            for (const tile of frame.plan.tiles) {
              const rgba = await doc.renderPageRegion(tile.number, tile.region);
              if (next !== frame) break;
              contextOf(element).putImageData(
                new ImageData(rgba, tile.region.width, tile.region.height),
                tile.left,
                tile.top,
              );
            }
          }
          for (const strip of nearby.slice(frame.moving ? 1 : 0)) {
            if (next !== frame) break;
            await prefetch(strip);
          }
        } catch (error) {
          if (next === frame) frame.fail(error);
        }
        if (next === frame) next = null;
      }
    } finally {
      working = false;
    }
  }

  return {
    update(props: Props, density: number) {
      if (shown && shown.plan.scale !== density)
        element.style.imageRendering = "";
      const { layout, viewport } = props;
      next = null;
      if (
        props.positioning ||
        layout.papers.some(
          (p) =>
            !p.size &&
            p.top <= viewport.y + viewport.height &&
            p.top + p.height >= viewport.y,
        )
      )
        return;
      const plan = viewportTiles(layout, viewport, density);
      // Home/End can replace the page window before the parent restores
      // its scroll position. An empty plan must not replace a complete frame.
      if (!plan.tiles.length) return;
      const strips = previewStrips(layout, plan);
      const keys = new Set(strips.map((s) => s.key));
      for (const [key, image] of cache) {
        if (keys.has(key)) continue;
        if (image) release(image);
        cache.delete(key);
      }
      const moving =
        shown !== null &&
        (shown.plan.originX !== plan.originX ||
          shown.plan.originY !== plan.originY);
      const frame = { ...props, plan, strips, moving, density };
      try {
        present(frame);
      } catch (error) {
        props.fail(error);
        return;
      }
      next = frame;
      if (!working) {
        working = true;
        painting = painting.then(paint);
      }
    },
    close() {
      next = shown = null;
      for (const image of cache.values()) if (image) release(image);
      cache.clear();
      release(element);
    },
  };
}

export const PdfSurface = memo(function PdfSurface(props: Props) {
  const ratio = useSyncExternalStore(watchDensity, reportedDensity);
  const { percent } = useSyncExternalStore(subscribeZoom, currentZoom);
  const density = useMemo(
    () => display(ratio, percent / 100).density,
    [ratio, percent],
  );
  const canvas = useRef<HTMLCanvasElement>(null);
  const current = useRef<ReturnType<typeof reader> | null>(null);
  useLayoutEffect(() => {
    if (!canvas.current) return;
    const active = reader(canvas.current, props.document);
    current.current = active;
    return () => {
      active.close();
      current.current = null;
    };
  }, [props.document]);
  useLayoutEffect(
    () => current.current?.update(props, density),
    [props, density],
  );
  return <canvas ref={canvas} inert className="pdf-surface" />;
});
