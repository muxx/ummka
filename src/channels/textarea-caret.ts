import { timelineZoom } from "./timeline-scroll-range.ts";

export type CaretSide = "start" | "end" | number;

// A soft wrap has one character offset for two visual caret positions.
export function caretSideFromNavigation(
  event: KeyboardEvent | PointerEvent,
): CaretSide | undefined {
  if (event instanceof PointerEvent) {
    const field = event.target;
    if (field instanceof HTMLTextAreaElement)
      return (
        (event.clientY - field.getBoundingClientRect().top) /
          timelineZoom(field) +
        field.scrollTop
      );
  } else if (/^(Arrow|Home$|End$|Page)/.test(event.key)) {
    return event.key === "End" || (event.metaKey && event.key === "ArrowRight")
      ? "end"
      : "start";
  }
}

// A textarea has no DOM range for its caret. Only measure wrapped text when
// the reader has moved off the end and even the field no longer fits.
export function revealTextareaCaret(
  field: HTMLTextAreaElement,
  offset: number,
  available: number,
  side: CaretSide,
) {
  const style = getComputedStyle(field);
  const mirror = document.createElement("div");
  Object.assign(mirror.style, {
    position: "fixed",
    visibility: "hidden",
    pointerEvents: "none",
    boxSizing: "border-box",
    width: `${field.clientWidth}px`,
    font: style.font,
    lineHeight: style.lineHeight,
    padding: style.padding,
    whiteSpace: style.whiteSpace,
    overflowWrap: style.overflowWrap,
    letterSpacing: style.letterSpacing,
    tabSize: style.tabSize,
  });
  // The same offset can be on either side of a soft wrap. Keep both
  // lines visible when possible, and honor End in a one-line viewport.
  const before = document.createElement("span");
  const after = document.createElement("span");
  before.textContent = field.value.slice(0, offset);
  after.textContent = field.value.slice(offset);
  mirror.append(before, after);
  field.after(mirror);
  const lines = before.getClientRects();
  const previous = lines[lines.length - 1];
  const next = after.getClientRects()[0];
  const y = mirror.getBoundingClientRect().top;
  mirror.remove();
  const wrapped =
    previous && previous.top < next.top && field.value[offset - 1] !== "\n";
  const bounds = field.getBoundingClientRect();
  const both =
    wrapped && next.bottom - previous.top <= Math.min(available, bounds.height);
  // A pointer gives the visual row in text coordinates, before the resize.
  const scale = timelineZoom(field);
  // Span bounds omit line leading. Split the gap between adjacent rows
  // and include the first pixel of the lower line for rounded touch points.
  const atEnd =
    side === "end" ||
    (typeof side === "number" &&
      wrapped &&
      side * scale < Math.floor((previous.bottom + next.top) / 2 - y));
  const line = wrapped && atEnd ? previous : next;
  const start = both ? previous.top : line.top;
  const height = both ? next.bottom - start : line.height;
  // The field's own scrollport can shrink independently of the timeline.
  const row = start - y;
  const offsetY = row - field.scrollTop * scale;
  if (offsetY < 0) field.scrollTop = row / scale;
  else if (offsetY + height > bounds.height)
    field.scrollTop = (row + height - bounds.height) / scale;
  const top = bounds.top + row - field.scrollTop * scale;
  return { top, bottom: top + height, height };
}
