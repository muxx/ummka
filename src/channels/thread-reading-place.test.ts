import { expect, onTestFinished, test, vi } from "vitest";
import {
  confirmedReplyOffset,
  firstVisibleThreadReply,
  replyContentBounds,
  threadPreviewInset,
  threadUnreadInset,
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

test("a wrapped heading reserves room only for its group while the first line fits", () => {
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
  const targetBody = document.createElement("div");
  targetBody.className = "timeline-post-body";
  const paragraph = document.createElement("p");
  paragraph.textContent = "First line";
  targetBody.append(paragraph);
  target.append(targetBody);
  let top = 120;
  mockTextLines(() => top, 28);
  expect(threadPreviewInset(pane, target)).toBe(160);
  top = 130;
  expect(threadPreviewInset(pane, target)).toBe(140);
  target.getBoundingClientRect = () => new DOMRect(0, 0, 240, 50);
  expect(threadPreviewInset(pane, target)).toBe(160);
  first.parentElement?.after(document.createElement("hr"));
  expect(threadPreviewInset(pane, target)).toBe(56);
});

function pinnedReply() {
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
  const text = document.createElement("div");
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
  return {
    text,
    offsetAt(paneHeight: number, offset = 80, manual = false) {
      height = paneHeight;
      return confirmedReplyOffset(pane, row, offset, before, manual);
    },
  };
}

function mockTextLines(top: () => number, lineStep: number) {
  const createRange = document.createRange.bind(document);
  const ranges = vi.spyOn(document, "createRange").mockImplementation(() => {
    const range = createRange();
    range.getClientRects = () =>
      [
        new DOMRect(0, top(), 180, 27.5),
        new DOMRect(0, top() + lineStep, 180, 27.5),
      ] as unknown as DOMRectList;
    return range;
  });
  onTestFinished(() => ranges.mockRestore());
}

test("a moved pin uses the confirmed header unless the reader has scrolled", () => {
  const { text, offsetAt } = pinnedReply();
  expect(offsetAt(400, 120, true)).toBe(76);
  expect(offsetAt(400, 120)).toBe(64);
  expect(offsetAt(400)).toBe(64);
  expect(offsetAt(400, -5, true)).toBe(-49);

  // A single short line fits below the date even in the bottom fifth.
  text.getBoundingClientRect = () => new DOMRect(0, 225, 320, 25);
  expect(offsetAt(149)).toBe(60);
  expect(offsetAt(140)).toBe(140 / 5);
  text.remove();
  expect(offsetAt(140)).toBe(80);
});

test("clearing the date leaves room for the first line including a quoted heading's inset", () => {
  const { text, offsetAt } = pinnedReply();
  text.style.lineHeight = "22px";
  text.textContent = "First line";
  let top = 225;
  mockTextLines(() => top, 28);
  expect(offsetAt(150)).toBe(60);

  const quote = document.createElement("blockquote");
  const heading = document.createElement("h2");
  heading.textContent = "First line";
  quote.append(heading);
  text.replaceChildren(quote);
  top += 20;
  expect(offsetAt(150)).toBe(150 / 5);
  expect(offsetAt(166)).toBe(60);
});

test.each([
  ["post-formula-inline", "span", "inline-block"],
  ["post-formula-view", "div", "block"],
  ["post-formula-preview", "span", "block"],
] as const)(
  "%s keeps the whole fraction visible when clearing the date",
  (className, element, display) => {
    const { text, offsetAt } = pinnedReply();
    mockTextLines(() => 245, 45);
    const wrapper = document.createElement(element);
    wrapper.className = className;
    wrapper.style.display = display;
    const formula = document.createElement("span");
    formula.dataset.formula = "1 / 2";
    formula.textContent = "1 / 2";
    wrapper.append(formula);
    wrapper.getBoundingClientRect = () => new DOMRect(0, 225, 85, 65);
    text.replaceChildren(wrapper, " adjacent text");
    expect(offsetAt(166)).toBe(166 / 5);
    expect(offsetAt(180)).toBe(60);
  },
);

test("a wrapped first cell cannot hide a taller formula in the next column", () => {
  const { text, offsetAt } = pinnedReply();
  mockTextLines(() => 225, 28);
  const table = document.createElement("table");
  const row = table.createTHead().insertRow();
  row.insertCell().textContent = "Wrapped heading";
  const formula = document.createElement("span");
  formula.style.display = "inline-block";
  formula.getBoundingClientRect = () => new DOMRect(100, 225, 80, 65);
  row.insertCell().append(formula);
  row.getBoundingClientRect = () => new DOMRect(0, 225, 180, 65);
  text.append(table);
  expect(offsetAt(174)).toBe(174 / 5);
  expect(offsetAt(180)).toBe(60);
});

test("later wrapped lines in a text cell do not block date clearance", () => {
  const { text, offsetAt } = pinnedReply();
  mockTextLines(() => 225, 28);
  const table = document.createElement("table");
  const row = table.createTHead().insertRow();
  row.insertCell().textContent = "Long wrapped heading";
  row.insertCell().textContent = "Label";
  row.insertCell();
  row.getBoundingClientRect = () => new DOMRect(0, 225, 180, 65);
  text.append(table);
  expect(offsetAt(150)).toBe(60);
  expect(offsetAt(149)).toBe(149 / 5);
});

test.each([1, 1.25])(
  "grouping and page order agree on the first unread text at zoom %s",
  (zoom) => {
    const { pane, rows } = replies();
    Object.defineProperties(pane, {
      currentCSSZoom: { value: zoom },
      clientHeight: { value: 268 },
    });
    const rect = (top: number, height: number) =>
      new DOMRect(0, top * zoom, 320 * zoom, height * zoom);
    const expanded = rows[0].row;
    const target = rows[1].row;
    function body(row: HTMLElement, top: number, inset: number) {
      const body = document.createElement("div");
      body.className = "timeline-post-body";
      const text = document.createElement("p");
      body.append(text);
      row.append(body);
      row.getBoundingClientRect = () => rect(top, 54);
      text.getBoundingClientRect = () => rect(top + inset, 18);
      return { body, text };
    }
    const header = document.createElement("header");
    header.getBoundingClientRect = () => rect(0, 24);
    const group = body(expanded, 0, 32);
    group.body.prepend(header);
    target.dataset.continuation = "";
    const { text } = body(target, 100, 5);
    const preview = threadPreviewInset(pane, target);
    header.getBoundingClientRect = () => rect(0, 41);
    group.text.getBoundingClientRect = () => rect(49, 18);
    const wrappedPreview = threadPreviewInset(pane, target);
    expect(wrappedPreview).toBeCloseTo(preview + 17);
    const marker = document.createElement("div");
    marker.dataset.liveUnread = "";
    marker.getBoundingClientRect = () => rect(81, 19);
    target.before(marker);
    delete target.dataset.continuation;
    text.getBoundingClientRect = () => rect(132, 18);
    const confirmed = confirmedReplyOffset(pane, target, preview, 5, false);
    expect(confirmed).toBeCloseTo(268 / 5);
    expect(threadUnreadInset(pane, marker) + 19).toBeCloseTo(confirmed);
    expect(confirmed + 32).toBeCloseTo(preview + 5);
    // The pinned, edited group header wrapped, but the new header did not.
    expect(
      confirmedReplyOffset(pane, target, wrappedPreview, 5, false),
    ).toBeCloseTo(confirmed);
    expect(
      confirmedReplyOffset(pane, target, wrappedPreview, 5, true),
    ).toBeCloseTo(confirmed + 17);
  },
);

test.each([1, 1.25])(
  "a wrapped heading leaves the first unread line visible in a short pane at zoom %s",
  (zoom) => {
    const { pane, rows } = replies();
    Object.defineProperties(pane, {
      currentCSSZoom: { value: zoom },
      clientHeight: { value: 115, configurable: true },
    });
    const rect = (top: number, height: number) =>
      new DOMRect(0, top * zoom, 290 * zoom, height * zoom);
    pane.className = "timeline-day-group";
    const date = document.createElement("div");
    date.className = "timeline-day";
    date.getBoundingClientRect = () => rect(0, 35);
    pane.prepend(date);
    const target = rows[1].row;
    const marker = document.createElement("div");
    marker.dataset.liveUnread = "";
    marker.getBoundingClientRect = () => rect(81, 19);
    target.before(marker);
    target.getBoundingClientRect = () => rect(100, 160);
    const body = document.createElement("div");
    body.className = "timeline-post-body";
    const text = document.createElement("p");
    text.getBoundingClientRect = () => rect(190, 22);
    body.append(document.createElement("header"), text);
    target.append(body);
    const direct = threadUnreadInset(pane, marker) + 19;
    expect(direct).toBe(2);
    expect(confirmedReplyOffset(pane, target, 86, 5, false)).toBe(direct);
    expect(confirmedReplyOffset(pane, target, 86, 5, true)).toBe(1);

    // A compact multiline system post has no author heading to clear the date.
    Object.defineProperty(pane, "clientHeight", { value: 75 });
    body.querySelector("header")?.remove();
    text.textContent = "First visible line";
    text.getBoundingClientRect = () => rect(105, 120);
    mockTextLines(() => 105 * zoom, 28 * zoom);
    const system = threadUnreadInset(pane, marker) + 19;
    expect(system + 5).toBeGreaterThanOrEqual(35);
    expect(system + 5 + 27.5 / zoom).toBeLessThanOrEqual(75);
    expect(confirmedReplyOffset(pane, target, 15, undefined, false)).toBe(
      system,
    );
    expect(confirmedReplyOffset(pane, target, 15, undefined, true)).toBe(15);
  },
);
