import {
  captureReceiptPosition,
  restoreTimelineAnchor,
  setTimelineScrollTop,
} from "../../src/channels/timeline-viewport.ts";

// Use the native scroll clamp. The oldest row has a fractional height.
// A receipt can move a send to either side of another pending send.
export function checkReceiptPosition(host: HTMLElement) {
  checkReceipt(host, [0], [0]);
  checkReceipt(host, [0, 1], [0]);
  checkReceipt(host, [1, 0], [0]);
  checkReceipt(host, [1, 0], [1]);
  // The middle row keeps its index, but two receipts cross it.
  checkReceipt(host, [2, 1, 0], [0, 2]);
  checkReceipt(host, [1, 0], [0], true);
  checkReceipt(host, [0], [0], false, 1);
  checkReceipt(host, [0], [0], false, 4);
}

function checkReceipt(
  host: HTMLElement,
  order: number[],
  receipts: number[],
  grow = false,
  away = 0,
) {
  const pane = document.createElement("section");
  pane.className = "timeline-scroll thread-feed";
  pane.style.cssText = "width:240px;height:220px";
  host.append(pane);
  function block(height: number, marker = false) {
    const node = document.createElement(marker ? "span" : "article");
    if (marker) node.className = "timeline-range-marker";
    else node.style.height = `${height}px`;
    pane.append(node);
    return node;
  }
  try {
    const start = block(0, true);
    const first = block(grow ? 204 : away ? 204.25 : 204.5);
    block(away ? 450.25 : 450);
    const stable = { id: "neighbor", createAt: 0 };
    const neighbor = block(44);
    neighbor.dataset.postId = stable.id;
    const pending = order.map((_, i) => ({
      id: `pending-${i}`,
      outgoing: {},
      createAt: i + 1,
    }));
    const nodes = pending.map((row, i) => {
      const node = block(57 - i * 8);
      node.dataset.postId = row.id;
      return node;
    });
    const end = block(0, true);
    const next = order.map((i, index) =>
      receipts.includes(i)
        ? { id: `posted-${i}`, localId: pending[i].id, createAt: index + 1 }
        : pending[i],
    );
    setTimelineScrollTop(pane, pane.scrollHeight);
    if (away) pane.scrollTop -= away;
    const top = pane.scrollTop;
    const previous = neighbor.getBoundingClientRect().top;
    const tail = nodes[nodes.length - 1];
    const before = tail.getBoundingClientRect().top;
    const receipt = captureReceiptPosition(
      pane,
      [stable, ...pending],
      [stable, ...next],
    );
    first.remove();
    order.forEach((i, index) => {
      nodes[i].dataset.postId = next[index].id;
      end.before(nodes[i]);
    });
    if (grow) nodes[0].style.height = "58px";
    setTimelineScrollTop(pane, pane.scrollHeight);
    const limit = pane.scrollTop;
    if (away)
      restoreTimelineAnchor(pane, neighbor, {
        top,
        offset:
          (previous - pane.getBoundingClientRect().top) /
          (pane.currentCSSZoom ?? 1),
      });
    receipt?.restore();
    const drift = Math.abs(previous - neighbor.getBoundingClientRect().top);
    const tailDrift = Math.abs(before - tail.getBoundingClientRect().top);
    setTimelineScrollTop(pane, pane.scrollHeight);
    if (grow) {
      if (!receipt || start.style.marginBottom || pane.scrollTop !== limit)
        throw Error("A receipt compensated for content growth");
      return;
    }
    if (
      !receipt ||
      (order.at(-1) === order.length - 1 && tailDrift > 0.05) ||
      drift > 0.05 ||
      pane.scrollTop !== limit
    )
      throw Error(
        `Receipt (${order}) shifted a visible reply or changed the scroll limit`,
      );
  } finally {
    pane.remove();
  }
}
