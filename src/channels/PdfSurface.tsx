import { memo, useLayoutEffect, useRef } from "react";
import {
  type PageLayout,
  type PdfDocument,
  viewportTiles,
} from "./pdf-layout.ts";

type Props = {
  onPresent?: () => void;
  document: PdfDocument;
  layout: PageLayout;
  viewport: { x: number; y: number; width: number; height: number };
  fail: (error: unknown) => void;
};
type PaintedViewport = Pick<Props, "document" | "layout"> & {
  scale: number;
  originX: number;
  originY: number;
};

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
  // Copy from the same canvas. The uncovered strips become transparent until their tiles arrive.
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

export const PdfSurface = memo(function PdfSurface(props: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const next = useRef<Props | null>(null);
  const working = useRef(false);
  const painted = useRef<PaintedViewport | null>(null);
  useLayoutEffect(() => {
    const element = canvas.current;
    if (!element) return;
    next.current = props;
    async function paint() {
      if (!element) return;
      try {
        while (next.current) {
          const frame = next.current;
          const plan = viewportTiles(
            frame.layout,
            frame.viewport,
            window.devicePixelRatio || 1,
          );
          if (
            element.width !== plan.canvasWidth ||
            element.height !== plan.canvasHeight
          ) {
            // Drop the previous backing before allocating the next viewport.
            element.width = 0;
            element.height = plan.canvasHeight;
            element.width = plan.canvasWidth;
            painted.current = null;
          }
          element.style.width = `${plan.canvasWidth / plan.scale}px`;
          element.style.height = `${plan.canvasHeight / plan.scale}px`;
          element.style.transform = `translate(${frame.viewport.x}px,${frame.viewport.y}px)`;
          const context = element.getContext("2d");
          if (!context) throw Error("Canvas unavailable");
          const previous = painted.current;
          if (
            previous?.document === frame.document &&
            previous.layout === frame.layout &&
            previous.scale === plan.scale
          ) {
            shiftPixels(
              context,
              element,
              previous.originX - plan.originX,
              previous.originY - plan.originY,
            );
          } else {
            context.clearRect(0, 0, element.width, element.height);
          }
          painted.current = {
            document: frame.document,
            layout: frame.layout,
            scale: plan.scale,
            originX: plan.originX,
            originY: plan.originY,
          };
          try {
            for (const tile of plan.tiles) {
              const rgba = await frame.document.renderPageRegion(
                tile.number,
                tile.region,
              );
              if (next.current !== frame) break;
              context.putImageData(
                new ImageData(rgba, tile.region.width, tile.region.height),
                tile.left,
                tile.top,
              );
            }
            if (next.current === frame && plan.tiles.length)
              frame.onPresent?.();
          } catch (error) {
            if (next.current === frame) frame.fail(error);
          }
          if (next.current === frame) next.current = null;
        }
      } catch (error) {
        next.current?.fail(error);
        next.current = null;
      } finally {
        working.current = false;
      }
    }
    if (!working.current) {
      working.current = true;
      painting = painting.then(paint);
    }
    return () => {
      if (next.current === props) next.current = null;
    };
  }, [props]);
  useLayoutEffect(() => {
    const element = canvas.current;
    return () => {
      painted.current = null;
      if (element) {
        element.width = 0;
        element.height = 0;
      }
    };
  }, []);
  return <canvas ref={canvas} inert className="pdf-surface" />;
});
