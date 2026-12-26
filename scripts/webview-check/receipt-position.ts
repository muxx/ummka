import {
  captureReceiptPosition,
  setTimelineScrollTop,
} from "../../src/channels/timeline-viewport.ts";

// Use the real scroll clamp. The oldest row has a fractional height,
// while the outgoing article and the preceding reply keep their sizes.
export function checkReceiptPosition(host: HTMLElement) {
  for (const order of ["single", "stable", "earlier", "later"] as const)
    checkReceipt(host, order);
  checkReceipt(host, "later", true);
}

function checkReceipt(
  host: HTMLElement,
  order: "single" | "stable" | "earlier" | "later",
  grow = false,
) {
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
    const start = block(0, true);
    const first = block(grow ? 204 : 204.5);
    block(450);
    const neighbor = block(44);
    const sending = block(57);
    const other = order !== "single" ? block(49) : undefined;
    block(0, true);
    const stable = { id: "neighbor", createAt: 0 };
    const pending = {
      id: "pending",
      outgoing: {},
      createAt: order === "earlier" ? 4 : 1,
    };
    const published = {
      id: "posted",
      localId: pending.id,
      createAt: order === "later" ? 5 : 2,
    };
    const second = { id: "second", outgoing: {}, createAt: 3 };
    sending.dataset.postId = pending.id;
    neighbor.dataset.postId = stable.id;
    if (other) other.dataset.postId = second.id;
    if (order === "earlier" && other) sending.before(other);
    function rows(post: typeof pending | typeof published) {
      return other
        ? [stable, ...[post, second].sort((a, b) => a.createAt - b.createAt)]
        : [stable, post];
    }
    setTimelineScrollTop(pane, pane.scrollHeight);
    const previous = neighbor.getBoundingClientRect().top;
    const before = (other ?? sending).getBoundingClientRect().top;
    const restore = captureReceiptPosition(
      pane,
      rows(pending),
      rows(published),
    );
    first.remove();
    sending.dataset.postId = published.id;
    if (order === "earlier" && other) sending.after(other);
    if (order === "later" && other) sending.before(other);
    if (grow) sending.style.height = "58px";
    setTimelineScrollTop(pane, pane.scrollHeight);
    const limit = pane.scrollTop;
    restore?.();
    setTimelineScrollTop(pane, pane.scrollHeight);
    if (grow) {
      if (!restore || start.style.marginBottom || pane.scrollTop !== limit)
        throw Error("A receipt compensated for content growth");
      return;
    }
    if (
      !restore ||
      ((order === "single" || order === "stable") &&
        Math.abs(before - (other ?? sending).getBoundingClientRect().top) >
          0.05) ||
      Math.abs(previous - neighbor.getBoundingClientRect().top) > 0.05 ||
      pane.scrollTop !== limit
    )
      throw Error(
        `Receipt (${order}) shifted a visible reply or changed the scroll limit`,
      );
  } finally {
    pane.remove();
  }
}
