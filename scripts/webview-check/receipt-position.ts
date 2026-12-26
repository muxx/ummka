import {
  captureReceiptPosition,
  setTimelineScrollTop,
} from "../../src/channels/timeline-viewport.ts";

// Use the real scroll clamp. The oldest row has a fractional height,
// while the outgoing article and the preceding reply keep their sizes.
export function checkReceiptPosition(host: HTMLElement) {
  for (const secondPending of [false, true]) checkReceipt(host, secondPending);
}

function checkReceipt(host: HTMLElement, secondPending: boolean) {
  const pane = document.createElement("section");
  pane.className = "timeline-scroll thread-feed";
  pane.style.cssText = "width:240px;height:180px";
  host.append(pane);
  function block(height: number, marker = false) {
    const node = document.createElement(marker ? "span" : "article");
    if (marker) node.className = "timeline-range-marker";
    node.style.height = height + "px";
    pane.append(node);
    return node;
  }
  try {
    block(0, true);
    const first = block(204.5);
    block(450);
    const neighbor = block(57);
    const row = block(57);
    block(0, true);
    const pending = { id: "pending", outgoing: {}, createAt: 1 };
    const published = { id: "posted", localId: pending.id, createAt: 2 };
    const tail = secondPending
      ? [{ id: "second", outgoing: {}, createAt: 3 }]
      : [];
    const sending = secondPending ? neighbor : row;
    sending.dataset.postId = pending.id;
    if (secondPending) row.dataset.postId = "second";
    setTimelineScrollTop(pane, pane.scrollHeight);
    const before = row.getBoundingClientRect().top;
    const previous = neighbor.getBoundingClientRect().top;
    const restore = captureReceiptPosition(
      pane,
      [pending, ...tail],
      [published, ...tail],
    );
    first.remove();
    sending.dataset.postId = published.id;
    setTimelineScrollTop(pane, pane.scrollHeight);
    const limit = pane.scrollTop;
    restore?.();
    setTimelineScrollTop(pane, pane.scrollHeight);
    if (
      !restore ||
      Math.abs(before - row.getBoundingClientRect().top) > 0.05 ||
      Math.abs(previous - neighbor.getBoundingClientRect().top) > 0.05 ||
      pane.scrollTop !== limit
    )
      throw Error(
        "A receipt shifted a visible reply or changed the scroll limit",
      );
  } finally {
    pane.remove();
  }
}
