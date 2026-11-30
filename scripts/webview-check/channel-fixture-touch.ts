import { waitFor } from "@testing-library/dom";

export type NativeTouchPoint = readonly [number, number];
type Keyboard = { field: HTMLElement; closedHeight: number };

const nextFrame = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

export async function channelTouchPoint(
  action: HTMLElement,
  keyboard?: Keyboard,
): Promise<NativeTouchPoint> {
  const viewport = window.visualViewport;
  if (!viewport) throw Error("Missing Android visual viewport");
  function sample(view: VisualViewport) {
    const { left, top, width, height } = action.getBoundingClientRect();
    const {
      offsetLeft,
      offsetTop,
      width: visibleWidth,
      height: visibleHeight,
      scale,
    } = view;
    const ratio = window.devicePixelRatio;
    const point = [
      Math.round((left + width / 2) * ratio),
      Math.round((top + height / 2) * ratio),
    ] as const;
    const cssX = point[0] / ratio;
    const cssY = point[1] / ratio;
    const target = document.elementFromPoint(cssX, cssY);
    const focused = document.activeElement;
    if (
      !action.isConnected ||
      (keyboard &&
        (visibleHeight >= keyboard.closedHeight ||
          focused !== keyboard.field)) ||
      cssX < offsetLeft ||
      cssY < offsetTop ||
      cssX >= offsetLeft + visibleWidth ||
      cssY >= offsetTop + visibleHeight ||
      !action.contains(target)
    )
      throw Error(
        `Cannot tap ${action.textContent} at ${point.join(",")} (hit=${target?.tagName ?? "none"}, viewport=${offsetLeft},${offsetTop}+${visibleWidth}x${visibleHeight}, keyboard-up=${keyboard && visibleHeight < keyboard.closedHeight}, field-focused=${keyboard && focused === keyboard.field}, focused=${focused?.tagName ?? "none"}#${focused?.id ?? ""})`,
      );
    return {
      point,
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
        scale,
      ].join(","),
    };
  }
  // Android can report a docked IME before the WebView consumes its insets.
  return waitFor(
    async () => {
      await nextFrame();
      const before = sample(viewport);
      await nextFrame();
      const after = sample(viewport);
      if (before.geometry !== after.geometry)
        throw Error(
          `Channel tap geometry moved: ${before.geometry} → ${after.geometry}`,
        );
      return after.point;
    },
    { timeout: 4_000, onTimeout: (error) => error },
  );
}

export async function tapChannelControl(
  action: HTMLElement,
  drive: (locate: () => Promise<NativeTouchPoint>) => Promise<void>,
  keyboard?: Keyboard,
) {
  const listeners = new AbortController();
  const events: string[] = [];
  let point: NativeTouchPoint | undefined;
  let clicked = false;
  const observe = (event: PointerEvent | MouseEvent) => {
    if (!event.isTrusted || !(event.target instanceof Element)) return;
    if ("pointerType" in event && event.pointerType !== "touch") return;
    const hit = action.contains(event.target);
    events.push(
      `${event.type}=${hit ? "action" : event.target.tagName}@${event.clientX},${event.clientY}`,
    );
    if (event.type === "click" && hit) clicked = true;
  };
  for (const kind of [
    "pointerdown",
    "pointercancel",
    "pointerup",
    "click",
  ] as const)
    document.addEventListener(kind, observe, {
      capture: true,
      signal: listeners.signal,
    });
  try {
    await drive(async () => {
      point = await channelTouchPoint(action, keyboard);
      return point;
    });
    await waitFor(
      () => {
        if (!clicked)
          throw Error(
            `Android did not tap ${action.textContent} (requested=${point?.join(",")}, connected=${action.isConnected}, events=${events.join(" ") || "none"})`,
          );
      },
      { onTimeout: (error) => error },
    );
  } finally {
    listeners.abort();
  }
}
