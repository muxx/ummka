import { waitFor } from "@testing-library/dom";

function nextFrame() {
  return new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
}

async function tapPoint(
  field: HTMLInputElement,
  viewport: VisualViewport,
  closedHeight: number,
) {
  function sample() {
    const { left, top, width, height } = field.getBoundingClientRect();
    const ratio = devicePixelRatio;
    const {
      offsetLeft,
      offsetTop,
      width: visibleWidth,
      height: visibleHeight,
    } = viewport;
    const x = Math.round((left + width / 2) * ratio);
    const y = Math.round((top + height / 2) * ratio);
    const cssX = x / ratio;
    const cssY = y / ratio;
    const target = document.elementFromPoint(cssX, cssY);
    if (
      !field.closest("dialog[open]") ||
      Math.abs(visibleHeight - closedHeight) > 1 ||
      target !== field ||
      cssX < offsetLeft ||
      cssX >= offsetLeft + visibleWidth ||
      cssY < offsetTop ||
      cssY >= offsetTop + visibleHeight
    )
      throw Error(
        `Quick Switch field is not tappable at ${cssX},${cssY} (target=${target?.tagName ?? "none"}, viewport=${offsetLeft},${offsetTop}+${visibleWidth}x${visibleHeight}, closed height=${closedHeight})`,
      );
    return {
      point: [x, y],
      geometry: [
        left,
        top,
        width,
        height,
        offsetLeft,
        offsetTop,
        visibleWidth,
        visibleHeight,
        ratio,
        viewport.scale,
      ].join(","),
    };
  }
  return waitFor(
    async () => {
      await nextFrame();
      const before = sample();
      await nextFrame();
      const after = sample();
      if (after.geometry !== before.geometry)
        throw Error(
          `Quick Switch tap geometry still moving: ${before.geometry} → ${after.geometry}`,
        );
      return after.point;
    },
    { timeout: 4000, onTimeout: (error) => error },
  );
}

export async function tapQuickSwitchField(
  field: HTMLInputElement,
  viewport: VisualViewport,
  closedHeight: number,
  tap: (point: number[]) => Promise<void>,
) {
  const point = await tapPoint(field, viewport, closedHeight);
  const focusedBefore = document.activeElement === field;
  const listeners = new AbortController();
  let count = 0;
  let firstTouch: PointerEvent | undefined;
  document.addEventListener(
    "pointerdown",
    (event) => {
      if (!event.isTrusted || event.pointerType !== "touch") return;
      count++;
      firstTouch ??= event;
    },
    { capture: true, signal: listeners.signal },
  );
  function describe() {
    const target = firstTouch?.target;
    const hit =
      target === field
        ? "field"
        : target instanceof Element
          ? target.tagName
          : "none";
    return `requested=${point.join(",")} touches=${count} hit=${hit} CSS=${firstTouch?.clientX ?? "-"},${firstTouch?.clientY ?? "-"} focused=${focusedBefore}→${document.activeElement === field}`;
  }
  try {
    await tap(point);
  } catch (error) {
    throw Error(
      `Quick Switch native IME did not show (${describe()}): ${error instanceof Error ? error.message : "native input rejected"}`,
      { cause: error },
    );
  } finally {
    listeners.abort();
  }
  if (count !== 1 || firstTouch?.target !== field)
    throw Error(
      `Quick Switch expected one trusted touch on its field (${describe()})`,
    );
  return describe();
}
