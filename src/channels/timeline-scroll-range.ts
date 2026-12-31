// Older WebKit scales DOMRects but does not expose currentCSSZoom.
// Skip the ancestor walk at normal scale. The rounded width is a hint,
// not a conversion factor: a small error drifts on long scrolls.
export function timelineZoom(element: HTMLElement) {
  if (element.currentCSSZoom) return element.currentCSSZoom;
  const width = element.offsetWidth;
  if (!width || Math.abs(element.getBoundingClientRect().width - width) <= 0.5)
    return 1;
  let scale = 1;
  for (
    let node: HTMLElement | null = element;
    node;
    node = node.parentElement
  ) {
    const zoom = getComputedStyle(node).zoom;
    const value = Number.parseFloat(zoom);
    if (value > 0) scale *= zoom.endsWith("%") ? value / 100 : value;
  }
  return scale;
}

function markerHeight(start: Element, end: Element, zoom: number) {
  return (
    (end.getBoundingClientRect().bottom - start.getBoundingClientRect().top) /
    zoom
  );
}

function retainedHeight(start: Element) {
  return start instanceof HTMLElement
    ? Number.parseFloat(start.style.getPropertyValue("--timeline-extent")) || 0
    : 0;
}

// An append or scroll can arrive between reflow and resize delivery.
// scrollHeight then includes the previous extent, unlike the flow markers.
export function hasRetainedOverflow(pane: HTMLElement) {
  const start = pane.firstElementChild,
    end = pane.lastElementChild;
  if (!start || !end) return false;
  const previous = retainedHeight(start);
  return (
    previous > 0 && markerHeight(start, end, timelineZoom(pane)) < previous
  );
}

// CSSOM rounds scrollHeight and clientHeight independently. Let the same
// engine clamp the old offset without ever writing to the reader’s viewport.
export function clampedTimelineOffset(
  pane: HTMLElement,
  previous: number,
  range: "natural" | "scrollable" = "natural",
) {
  const first = pane.firstElementChild,
    last = pane.lastElementChild;
  if (!first || !last) return;
  const document = pane.ownerDocument;
  const zoom = timelineZoom(pane);
  const box = pane.getBoundingClientRect();
  const style = getComputedStyle(pane);
  const height =
    Math.max(
      markerHeight(first, last, zoom),
      range === "scrollable" ? retainedHeight(first) : 0,
    ) +
    Number.parseFloat(style.paddingTop) +
    Number.parseFloat(style.paddingBottom);
  const probe = document.createElement("div");
  const content = document.createElement("div");
  probe.style.cssText =
    "position:fixed;left:0;visibility:hidden;pointer-events:none;overflow-y:scroll;overflow-x:hidden;width:40px;padding:0;border:0;margin:0;";
  probe.style.zoom = String(zoom / timelineZoom(document.body));
  probe.style.top = `${box.top / zoom}px`;
  probe.style.height = `${box.height / zoom}px`;
  content.style.height = `${height}px`;
  probe.append(content);
  document.body.append(probe);
  try {
    probe.scrollTop = previous;
    return probe.scrollTop;
  } finally {
    probe.remove();
  }
}

// A synchronous layout read between two card resizes can clamp scrollTop
// to a temporary end. Once the second card grows, that offset is identical
// to a real scroll up delivered before its scroll event. Keep the previous
// extent as overflow only until the next layout sample. The markers stay in
// normal flow, so they always measure the real content, including a shrink.
export function syncTimelineExtent(pane: HTMLElement) {
  const start = pane.firstElementChild;
  const end = pane.lastElementChild;
  if (!(start instanceof HTMLElement) || !end) return;
  const height = pane.hasAttribute("data-reading-end")
    ? markerHeight(start, end, timelineZoom(pane))
    : 0;
  // Rounded CSSOM heights can match even with a nonzero scroll range.
  const value = height > 0 ? `${height}px` : "";
  if (start.style.getPropertyValue("--timeline-extent") !== value)
    start.style.setProperty("--timeline-extent", value);
}
