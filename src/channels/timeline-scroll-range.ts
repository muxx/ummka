// CSSOM rounds scrollHeight and clientHeight independently. Let the same
// engine clamp the old offset without ever writing to the reader’s viewport.
export function clampedTimelineOffset(pane: HTMLElement, previous: number) {
  const first = pane.firstElementChild,
    last = pane.lastElementChild;
  if (!first || !last) return;
  const document = pane.ownerDocument;
  const zoom = pane.currentCSSZoom ?? 1;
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
  probe.style.zoom = String(zoom / (document.body.currentCSSZoom ?? 1));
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
