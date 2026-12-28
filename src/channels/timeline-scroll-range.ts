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

// CSSOM rounds scrollHeight and clientHeight independently. Let the same
// engine clamp the old offset without ever writing to the reader’s viewport.
export function clampedTimelineOffset(pane: HTMLElement, previous: number) {
  const first = pane.firstElementChild,
    last = pane.lastElementChild;
  if (!first || !last) return;
  const document = pane.ownerDocument;
  const zoom = timelineZoom(pane);
  const box = pane.getBoundingClientRect();
  const style = getComputedStyle(pane);
  const height =
    (last.getBoundingClientRect().bottom - first.getBoundingClientRect().top) /
      zoom +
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
