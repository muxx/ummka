import { expect, onTestFinished, test, vi } from "vitest";
import {
  confirmedReplyOffset,
  firstVisibleThreadReply,
  replyContentBounds,
  threadPreviewInset,
  visibleThreadReplyOffset,
} from "./thread-reading-place.ts";

function replies() {
  const pane = document.createElement("section");
  let reads = 0;
  let y = 16;
  const rows = Array.from({ length: 240 }, (_, index) => {
    const reply = document.createElement("div");
    reply.className = "thread-reply";
    const row = document.createElement("article");
    row.dataset.postId = String(index);
    reply.append(row);
    pane.append(reply);
    const box = new DOMRect(0, y, 400, 18 + (index % 9) * 4.5);
    y = box.bottom + (index % 5 === 0 ? 24 : 0);
    row.getBoundingClientRect = () => {
      reads++;
      return box;
    };
    return { row, box };
  });
  return { pane, rows, reads: () => reads };
}

test("thread anchors match a forward scan across gaps, partial rows and exact edges", () => {
  const { pane, rows } = replies();
  for (const { box } of rows) {
    for (const top of [box.top, box.bottom - 0.25, box.bottom]) {
      const bounds = new DOMRect(0, top, 400, 12);
      const expected = rows.find(
        ({ box }) => box.bottom > top && box.top < bounds.bottom,
      );
      const actual = firstVisibleThreadReply(pane, bounds);
      expect(actual?.row).toBe(expected?.row);
      expect(actual?.top).toBe(expected?.box.top);
    }
  }
});

test("finding a late reply takes logarithmically many measurements, and the first takes one", () => {
  const { pane, rows, reads } = replies();
  expect(firstVisibleThreadReply(pane, rows[0].box)?.row).toBe(rows[0].row);
  expect(reads()).toBe(1);
  const last = rows[rows.length - 1];
  expect(firstVisibleThreadReply(pane, last.box)?.row).toBe(last.row);
  expect(reads() - 1).toBeLessThanOrEqual(
    1 + Math.ceil(Math.log2(rows.length)),
  );
});

test.each([1, 1.25])(
  "selection motion keeps the same reply offset at scale %s",
  (zoom) => {
    const { pane, rows } = replies();
    const { row, box } = rows[120];
    document.body.append(pane);
    onTestFinished(() => pane.remove());
    Object.defineProperty(pane, "currentCSSZoom", { value: zoom });
    const wrapper = row.parentElement as HTMLElement;
    wrapper.dataset.selectionEnter = "";
    wrapper.style.translate = "0px 32px";
    row.getBoundingClientRect = () =>
      new DOMRect(0, box.top + 32 * zoom, 400, box.height);
    const bounds = new DOMRect(0, box.top + 2 * zoom, 400, 20);
    const found = firstVisibleThreadReply(pane, bounds);
    expect(visibleThreadReplyOffset(pane, row, bounds)).toBe(-2);
    expect(found?.row).toBe(row);
    expect(found?.top).toBe(box.top);
    expect(found?.shift).toBe(32 * zoom);
  },
);

test("a reply without a layout box cannot hide an earlier visible reply", () => {
  const { pane, rows } = replies();
  rows[120].row.getBoundingClientRect = () => new DOMRect();
  expect(firstVisibleThreadReply(pane, rows[56].box)?.row).toBe(rows[56].row);
});

test("the compact drawer hides the thread without measuring its mounted replies", () => {
  const { pane, rows, reads } = replies();
  pane.style.display = "none";
  for (const { box } of rows) {
    box.y = 0;
    box.height = 0;
  }
  expect(
    firstVisibleThreadReply(pane, pane.getBoundingClientRect()),
  ).toBeUndefined();
  expect(reads()).toBe(0);
});

test("a wrapped heading reserves room only for its own group and leaves half the pane free", () => {
  const { pane, rows } = replies();
  Object.defineProperties(pane, {
    currentCSSZoom: { value: 1.25 },
    clientHeight: { value: 280 },
  });
  const first = rows[0].row;
  const target = rows[2].row;
  const header = document.createElement("header");
  const body = document.createElement("div");
  body.className = "timeline-post-body";
  body.append(header);
  first.append(body);
  header.getBoundingClientRect = () => new DOMRect(0, 0, 240, 65);
  expect(threadPreviewInset(pane, target)).toBe(56);
  target.dataset.continuation = "";
  rows[1].row.dataset.continuation = "";
  expect(threadPreviewInset(pane, target)).toBe(64 + 52);
  target.getBoundingClientRect = () => new DOMRect(0, 0, 240, 220);
  header.getBoundingClientRect = () => new DOMRect(0, 0, 240, 120);
  expect(threadPreviewInset(pane, target)).toBe(140);
  target.getBoundingClientRect = () => new DOMRect(0, 0, 240, 50);
  expect(threadPreviewInset(pane, target)).toBe(160);
  first.parentElement?.after(document.createElement("hr"));
  expect(threadPreviewInset(pane, target)).toBe(56);
});

test("a moved pin and a taller author preserve the text until it meets the sticky date", () => {
  const { pane, rows } = replies();
  let height = 400;
  document.body.append(pane);
  onTestFinished(() => pane.remove());
  Object.defineProperties(pane, {
    currentCSSZoom: { value: 1.25 },
    clientHeight: { get: () => height },
  });
  pane.className = "timeline-day-group";
  const day = document.createElement("div");
  day.className = "timeline-day";
  day.getBoundingClientRect = () => new DOMRect(0, 0, 320, 40);
  pane.prepend(day);
  const row = rows[1].row;
  row.getBoundingClientRect = () => new DOMRect(0, 140, 320, 180);
  const body = document.createElement("div");
  body.className = "timeline-post-body";
  const pin = document.createElement("span");
  pin.className = "timeline-pin";
  const text = document.createElement("p");
  body.append(pin, text);
  row.append(body);
  text.getBoundingClientRect = () => new DOMRect(0, 170, 320, 80);
  const before = replyContentBounds(pane, row)?.inset;
  if (before !== 24) throw Error("Expected content below the pin");
  const marker = document.createElement("div");
  marker.dataset.liveUnread = "";
  marker.getBoundingClientRect = () => new DOMRect(0, 105, 320, 30);
  row.before(marker);
  const header = document.createElement("header");
  header.append(pin);
  body.prepend(header);
  text.getBoundingClientRect = () => new DOMRect(0, 225, 320, 80);
  expect(confirmedReplyOffset(pane, row, 120, before, false)).toBe(76);
  expect(confirmedReplyOffset(pane, row, 80, before, false)).toBe(60);
  expect(confirmedReplyOffset(pane, row, -5, before, true)).toBe(-49);
  // For a longer message the first line still needs to fit.
  text.style.lineHeight = "22px";
  text.textContent = "First line";
  let top = 225;
  let lineStep = 28;
  const createRange = document.createRange.bind(document);
  const ranges = vi.spyOn(document, "createRange").mockImplementation(() => {
    const range = createRange();
    range.getClientRects = () =>
      [
        new DOMRect(0, top, 180, 27.5),
        new DOMRect(0, top + lineStep, 180, 27.5),
      ] as unknown as DOMRectList;
    return range;
  });
  onTestFinished(() => ranges.mockRestore());
  height = 150;
  expect(confirmedReplyOffset(pane, row, 80, before, false)).toBe(60);
  // A Markdown heading inside a quote starts below the outer text box.
  const quote = document.createElement("blockquote");
  const heading = document.createElement("h2");
  heading.textContent = "First line";
  quote.append(heading);
  text.replaceChildren(quote);
  top += 20;
  expect(confirmedReplyOffset(pane, row, 80, before, false)).toBe(36);
  height = 166;
  expect(confirmedReplyOffset(pane, row, 80, before, false)).toBe(60);
  // The fraction is one inline box. Its internal text fits on its own,
  // but clearing the date would cut off the bottom of the fraction.
  const formula = document.createElement("span");
  formula.style.display = "inline-block";
  formula.textContent = "1 / 2";
  formula.getBoundingClientRect = () => new DOMRect(0, 225, 85, 65);
  lineStep = 45;
  text.replaceChildren(formula, " adjacent text");
  expect(confirmedReplyOffset(pane, row, 80, before, false)).toBe(36);
  height = 180;
  expect(confirmedReplyOffset(pane, row, 80, before, false)).toBe(60);
  text.replaceChildren();
  height = 149;
  // A single short line fits below the date even in the bottom fifth.
  text.getBoundingClientRect = () => new DOMRect(0, 225, 320, 25);
  expect(confirmedReplyOffset(pane, row, 80, before, false)).toBe(60);
  height = 140;
  expect(confirmedReplyOffset(pane, row, 80, before, false)).toBe(36);
  text.remove();
  expect(confirmedReplyOffset(pane, row, 80, before, false)).toBe(80);
});
