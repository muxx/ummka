import { afterEach, expect, test, vi } from "vitest";
import { isAndroid } from "../build-platform.ts";
import { unreadViewportPosition } from "./live-unread.ts";
import * as scrollRange from "./timeline-scroll-range.ts";
import {
  appendedMessagePosition,
  captureReceiptPosition,
  consumeTimelineScroll,
  isWithinFollowDistance,
  measureTimeline,
  observeTimelineOffset,
  pendingTimelineMovement,
  positionTimelineTarget,
  recordTimelineScroll,
  restoreTimelineAnchor,
  setTimelineScrollTop,
  trackTimelineReader,
  withinThreadReceiptDistance,
} from "./timeline-viewport.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function viewport(distance: number, zoom = 1) {
  const pane = document.createElement("section");
  Object.defineProperties(pane, {
    scrollHeight: { value: 1280 },
    clientHeight: { value: 320 },
    currentCSSZoom: { value: zoom },
  });
  pane.scrollTop = 960 - distance;
  pane.setAttribute("data-reading-end", "");
  return pane;
}

test("placing the final unread marker reaches the physical end beyond the rounded range", () => {
  const pane = viewport(20, 1.25);
  let top = pane.scrollTop;
  Object.defineProperty(pane, "scrollTop", {
    get: () => top,
    set: (value: number) => {
      top = Math.min(value, 961);
    },
  });
  const marker = document.createElement("div");
  marker.getBoundingClientRect = () => new DOMRect(0, 180, 400, 24);
  top = 960;
  restoreTimelineAnchor(pane, marker, { offset: 40 });
  expect(top).toBe(961);
  top = 940;
  const correction = restoreTimelineAnchor(pane, marker, { top, offset: 40 });
  expect(correction).toEqual({ top: 961, remainder: 0, clamped: true });
});

test.each([
  { start: 200, truncate: true, expected: 221 },
  { start: 200, truncate: false, expected: 220.9875 },
  { start: 939, truncate: true, expected: 959 },
])(
  "a fractional reflow at $start preserves the closest safe offset (truncate: $truncate)",
  ({ start, truncate, expected }) => {
    const zoom = 1.25;
    const pane = viewport(960 - start, zoom);
    let top = start;
    Object.defineProperty(pane, "scrollTop", {
      get: () => top,
      set: (value: number) => {
        top = truncate ? Math.trunc(value) : value;
      },
    });
    const row = document.createElement("article");
    const shift = 20.9875;
    row.getBoundingClientRect = () =>
      new DOMRect(0, (start + shift - top) * zoom, 300, 40);
    const correction = restoreTimelineAnchor(pane, row, { top, offset: 0 });
    expect(top).toBeCloseTo(expected);
    expect(correction.remainder).toBeCloseTo(start + shift - expected);

    // Reversing the layout change must cancel the fractional error.
    row.getBoundingClientRect = () =>
      new DOMRect(0, (start - top) * zoom, 300, 40);
    restoreTimelineAnchor(
      pane,
      row,
      { top, offset: correction.remainder },
      correction,
    );
    expect(top).toBeCloseTo(start);
  },
);

test.each([1, 1.25, 4])(
  "shows the start of a tall reply and offsets unread dividers at zoom %s",
  (zoom) => {
    const pane = viewport(760, zoom);
    const row = document.createElement("article");
    vi.spyOn(pane, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 40, 300, 320 * zoom),
    );
    vi.spyOn(row, "getBoundingClientRect").mockImplementation(
      () =>
        new DOMRect(0, 40 + (500 - pane.scrollTop + 3) * zoom, 300, 420 * zoom),
    );
    positionTimelineTarget(pane, row, "center", 3);
    expect(pane.scrollTop).toBeCloseTo(500);
    for (const inset of [64, 95]) {
      positionTimelineTarget(pane, row, inset, 3);
      expect(pane.scrollTop).toBeCloseTo(500 - inset);
    }
  },
);

test.each([0, 2, 6, 8, 9, 10, 20, 39, 40, 41, 80])(
  "follow and read at %i CSS pixels",
  (distance) => {
    const pane = viewport(distance);
    expect(isWithinFollowDistance(pane)).toBe(distance <= 40);
    expect(measureTimeline(pane, true).atBottom).toBe(distance <= 2);
    expect(measureTimeline(pane).atBottom).toBe(distance <= 2);
    expect(unreadViewportPosition(pane, "channel")).toBe(
      distance <= 2 ? "following" : "away",
    );
    expect(unreadViewportPosition(pane, "thread")).toBe(
      distance < 8 ? "following" : "away",
    );
  },
);

test.each([1, 2.625, 3])(
  "follow distance stays in CSS pixels at density %i",
  (density) => {
    vi.stubGlobal("devicePixelRatio", density);
    for (const zoom of [0.8, 0.9, 1, 1.1, 1.25, 4]) {
      const step = 1 / (density * zoom);
      expect(isWithinFollowDistance(viewport(40 - step, zoom))).toBe(true);
      expect(isWithinFollowDistance(viewport(40, zoom))).toBe(true);
      expect(isWithinFollowDistance(viewport(40 + step, zoom))).toBe(false);
    }
  },
);

test.runIf(isAndroid)(
  "a thread can follow a new reply beyond the Android receipt cutoff",
  () => {
    vi.stubGlobal("devicePixelRatio", 2.625);
    const zoom = 4;
    for (const pixels of [60, 61]) {
      const pane = viewport(pixels / (2.625 * zoom), zoom);
      expect(isWithinFollowDistance(pane)).toBe(true);
      expect(withinThreadReceiptDistance(pane)).toBe(pixels === 60);
    }
  },
);

test.each([40, 41])(
  "a range clamp keeps the pre-layout follow decision at %i CSS pixels",
  (distance) => {
    const pane = document.createElement("section");
    let limit = 960;
    Object.defineProperties(pane, {
      clientHeight: { value: 320 },
      scrollHeight: { get: () => 320 + limit },
    });
    vi.spyOn(scrollRange, "clampedTimelineOffset").mockImplementation(
      (_, requested) => Math.min(requested, limit),
    );
    setTimelineScrollTop(pane, limit - distance);
    const saved = recordTimelineScroll(pane);
    limit = 800;
    pane.scrollTop = limit;
    expect(consumeTimelineScroll(pane, saved)).toBeUndefined();
    expect(saved.top).toBe(limit);
    expect(saved.maxTop).toBe(limit);
    const first = { id: "first", createAt: 1 };
    const next = { id: "next", createAt: 2 };
    expect(appendedMessagePosition(pane, [first], [first, next])).toBe(
      distance === 40 ? "end" : "anchor",
    );
    expect(consumeTimelineScroll(pane, saved)).toBe(0);
  },
);

test("a layout sample cannot consume a pending gesture or count an app write as one", () => {
  const pane = viewport(20);
  setTimelineScrollTop(pane, 940);
  pane.scrollTop = 908;
  expect(pendingTimelineMovement(pane)).toBe(-32);
  const saved = recordTimelineScroll(pane);
  expect(consumeTimelineScroll(pane, saved)).toBe(-32);
  expect(consumeTimelineScroll(pane, saved)).toBe(0);
  setTimelineScrollTop(pane, 780);
  expect(consumeTimelineScroll(pane, saved)).toBe(0);
});

test("only an appended tail can use the visual tolerance", () => {
  const pane = viewport(40);
  const a = { id: "a", createAt: 1 },
    b = { id: "b", createAt: 2 },
    c = { id: "c", createAt: 1 };
  expect(appendedMessagePosition(pane, [a], [a, b])).toBe("end");
  expect(appendedMessagePosition(viewport(80), [a], [a, b])).toBe("anchor");
  const pending = { id: "local", outgoing: {}, createAt: 3 };
  expect(appendedMessagePosition(pane, [a, pending], [a, b, pending])).toBe(
    "end",
  );
  const confirmed = { id: "server", localId: "local", createAt: 3 };
  expect(
    appendedMessagePosition(pane, [a, pending], [a, confirmed]),
  ).toBeUndefined();
  expect(appendedMessagePosition(pane, [a, pending], [a, b, confirmed])).toBe(
    "end",
  );
  for (const [before, after] of [
    [[a], [a]],
    [[a, b], [a]],
    [[b], [a, b]],
    [[a], [c]],
    [[a], [{ id: "b", localId: "a", createAt: 1 }]],
  ])
    expect(appendedMessagePosition(pane, before, after)).toBeUndefined();
});

test("the cutoff includes exactly sixty physical pixels at 150% display scale", () => {
  vi.stubGlobal("devicePixelRatio", 1.5);
  const pane = document.createElement("section");
  Object.defineProperties(pane, {
    scrollHeight: { value: 583 },
    clientHeight: { value: 70 },
  });
  vi.spyOn(scrollRange, "clampedTimelineOffset").mockReturnValue(
    512.6666870117188,
  );
  pane.scrollTop = 472.6666564941406;
  expect(isWithinFollowDistance(pane)).toBe(true);
  pane.scrollTop = 472;
  expect(isWithinFollowDistance(pane)).toBe(false);
});

test.each([
  [3546, 3464.54541015625],
  [3549, 3467.272705078125],
])(
  "a rounded height of %i at 110% zoom still probes the inclusive cutoff",
  (height, end) => {
    vi.stubGlobal("devicePixelRatio", 2);
    const pane = document.createElement("section");
    Object.defineProperties(pane, {
      scrollHeight: { value: height },
      clientHeight: { value: 80 },
      currentCSSZoom: { value: 1.1 },
    });
    vi.spyOn(scrollRange, "clampedTimelineOffset").mockReturnValue(end);
    pane.scrollTop = end - 40;
    expect(isWithinFollowDistance(pane)).toBe(true);
    pane.scrollTop -= 1 / 2.2;
    expect(isWithinFollowDistance(pane)).toBe(false);
  },
);

test("deep channel scrolls measure the visible range without reading every earlier post", () => {
  const pane = document.createElement("section");
  pane.getBoundingClientRect = () => new DOMRect(0, 10, 400, 60);
  let reads = 0;
  const posts = Array.from({ length: 240 }, (_, index) => {
    const row = document.createElement("article");
    row.dataset.postId = String(index);
    row.getBoundingClientRect = () => {
      reads++;
      return new DOMRect(0, index * 20 - pane.scrollTop + 10, 400, 20);
    };
    pane.append(row);
    return row;
  });
  posts[224].dataset.outgoing = "sending";
  pane.scrollTop = 4460.5;
  expect(measureTimeline(pane).anchors).toEqual([
    { id: "223", offset: -0.5, published: true },
    { id: "224", offset: 19.5, published: false },
    { id: "225", offset: 39.5, published: true },
    { id: "226", offset: 59.5, published: true },
  ]);
  expect(reads).toBeLessThanOrEqual(1 + Math.ceil(Math.log2(posts.length)) + 4);
  reads = 0;
  expect(measureTimeline(pane, false, posts[224]).anchors).toEqual([
    { id: "224", offset: 19.5, published: false },
  ]);
  expect(reads).toBe(1);
});

test("a grouped system event retains every visible ID at the top edge", () => {
  const pane = document.createElement("section");
  pane.getBoundingClientRect = () => new DOMRect(0, 20, 400, 50);
  pane.innerHTML =
    '<article data-post-id="before"></article><article data-post-id="event"><span data-post-id="member"></span></article><article data-post-id="next"></article>';
  const rows = pane.querySelectorAll<HTMLElement>("[data-post-id]");
  rows[0].getBoundingClientRect = () => new DOMRect(0, -20, 400, 20);
  rows[1].getBoundingClientRect = () => new DOMRect(0, 0, 400, 21);
  rows[2].getBoundingClientRect = () => new DOMRect(0, 0, 400, 20);
  rows[3].getBoundingClientRect = () => new DOMRect(0, 21, 400, 20);
  const ids = () => measureTimeline(pane).anchors.map(({ id }) => id);
  expect(ids()).toEqual(["event", "next"]);
  rows[2].getBoundingClientRect = rows[1].getBoundingClientRect;
  expect(ids()).toEqual(["event", "member", "next"]);
});

test("during thread entrance motion the painted replies can overlap out of order", () => {
  const pane = document.createElement("section");
  pane.dataset.selectionMotion = "up";
  pane.getBoundingClientRect = () => new DOMRect(0, 20, 400, 60);
  for (const [index, top] of [-14, 3, -2, 40].entries()) {
    const row = document.createElement("article");
    row.dataset.postId = String(index);
    row.getBoundingClientRect = () => new DOMRect(0, top, 400, 20);
    pane.append(row);
  }
  expect(measureTimeline(pane).anchors.map(({ id }) => id)).toEqual(["1", "3"]);
});

test("a hidden timeline does not read rows, even during a selection animation", () => {
  const pane = document.createElement("section");
  pane.dataset.selectionMotion = "down";
  const row = document.createElement("article");
  row.dataset.postId = "hidden";
  pane.append(row);
  const measure = vi.spyOn(row, "getBoundingClientRect");
  expect(measureTimeline(pane).anchors).toEqual([]);
  expect(measure).not.toHaveBeenCalled();
});

test.each([1, 1.25, 2])(
  "a linked target stays visible when the keyboard reduces the viewport at zoom %s",
  (zoom) => {
    const pane = viewport(760, zoom);
    const row = document.createElement("article");
    pane.getBoundingClientRect = () => new DOMRect(0, 40, 300, 320 * zoom);
    row.getBoundingClientRect = () =>
      new DOMRect(0, 40 + (600 - pane.scrollTop) * zoom, 300, 80 * zoom);
    restoreTimelineAnchor(pane, row, {
      top: pane.scrollTop,
      offset: 480,
      keepVisible: true,
    });
    expect(row.getBoundingClientRect().bottom).toBeCloseTo(
      pane.getBoundingClientRect().bottom,
    );
    restoreTimelineAnchor(pane, row, {
      top: pane.scrollTop,
      offset: 110,
      keepVisible: true,
    });
    expect(pane.scrollTop).toBeCloseTo(490);
  },
);

test.each([1, 1.25, 2])(
  "a linked card clears the sticky day on placement and reflow at zoom %s",
  (zoom) => {
    const pane = viewport(760, zoom);
    const group = document.createElement("section");
    const day = document.createElement("header");
    const row = document.createElement("article");
    group.className = "timeline-day-group";
    day.className = "timeline-day";
    group.append(day, row);
    pane.append(group);
    pane.getBoundingClientRect = () => new DOMRect(0, 40, 300, 320 * zoom);
    day.getBoundingClientRect = () => new DOMRect(0, 40, 300, 34 * zoom);
    let height = 316;
    row.getBoundingClientRect = () =>
      new DOMRect(0, 40 + (600 - pane.scrollTop) * zoom, 300, height * zoom);
    positionTimelineTarget(pane, row, "center");
    expect(pane.scrollTop).toBeCloseTo(566);
    for (height of [316, 275, 420]) {
      restoreTimelineAnchor(pane, row, {
        top: pane.scrollTop,
        offset: 2,
        keepVisible: true,
      });
      expect(pane.scrollTop).toBeCloseTo(566);
    }
  },
);

test.each([1, 1.25])(
  "a receipt keeps the fractional end position at zoom %s",
  (zoom) => {
    const pane = viewport(0, zoom);
    const start = document.createElement("span"),
      end = document.createElement("span");
    const row = document.createElement("article");
    const local = { id: "draft", outgoing: {}, createAt: 1 };
    const published = { id: "sent", localId: local.id, createAt: 2 };
    const peer = { id: "peer", createAt: 0 };
    row.dataset.postId = local.id;
    pane.append(start, row, end);
    document.body.append(pane);
    vi.spyOn(scrollRange, "clampedTimelineOffset").mockReturnValue(960);
    let y = 255.5,
      height = 57,
      below = 0;
    end.getBoundingClientRect = () =>
      new DOMRect(0, y * zoom + height + below, 180, 0);
    row.getBoundingClientRect = () =>
      new DOMRect(
        0,
        (y + (parseFloat(start.style.marginBottom) || 0)) * zoom,
        180,
        height,
      );
    try {
      expect(
        captureReceiptPosition(
          pane,
          [local],
          [{ ...published, localId: "other" }],
        ),
      ).toBeUndefined();
      const receipt = captureReceiptPosition(pane, [local], [published]);
      row.dataset.postId = published.id;
      y += 0.5;
      receipt?.restore();
      expect(row.getBoundingClientRect().top).toBe(255.5 * zoom);
      expect(start.style.marginBottom).toBe("-0.5px");
      expect(end.style.marginTop).toBe("0.5px");
      expect(pane.scrollTop).toBe(960);
      const second = { ...local, id: "second" };
      row.dataset.postId = second.id;
      const later = captureReceiptPosition(
        pane,
        [peer, published, second],
        [published, second],
      );
      y -= 0.25;
      later?.restore();
      expect(row.getBoundingClientRect().top).toBe(255.5 * zoom);
      const growth = captureReceiptPosition(
        pane,
        [peer, published, second],
        [published, second],
      );
      below += 1;
      y -= 1 / zoom;
      expect(growth).toBeDefined();
      growth?.restore();
      expect(start.style.marginBottom).toBe("-0.25px");
      row.dataset.postId = published.id;
      const changed = captureReceiptPosition(
        pane,
        [peer, published],
        [published],
      );
      height += 1;
      y -= 1;
      changed?.restore();
      expect(start.style.marginBottom).toBe("-0.25px");
      captureReceiptPosition(
        pane,
        [published],
        [published, { ...local, id: "next" }],
      )?.restore();
      expect(start.style.marginBottom).toBe("");
      expect(end.style.marginTop).toBe("");
    } finally {
      pane.remove();
    }
  },
);

test("a delayed receipt corrects the visible neighbor without taking the reader to the end", () => {
  const pane = viewport(0.5);
  pane.getBoundingClientRect = () => new DOMRect(0, 0, 320, 320);
  vi.spyOn(scrollRange, "clampedTimelineOffset").mockReturnValue(960);
  pane.innerHTML =
    '<span></span><article data-post-id="reader"></article><article data-post-id="local"></article><span></span>';
  const neighbor = pane.querySelector("article");
  if (!neighbor) throw Error("Missing neighbor");
  const start = pane.firstElementChild as HTMLElement;
  let y = -10;
  neighbor.getBoundingClientRect = () =>
    new DOMRect(0, y + (parseFloat(start.style.marginBottom) || 0), 200, 80);
  const old = { id: "reader", createAt: 1 };
  const local = { id: "local", createAt: 2, outgoing: {} };
  const sent = { id: "published", localId: local.id, createAt: 3 };
  document.body.append(pane);
  try {
    const restore = captureReceiptPosition(pane, [old, local], [old, sent]);
    y += 0.25;
    restore?.restore();
    expect(pane.scrollTop).toBe(959.5);
    expect(neighbor.getBoundingClientRect().top).toBe(-10);
  } finally {
    pane.remove();
  }
});

test.each([true, false])(
  "only a real range clamp preserves a held reply's reader at 125% (scroll delivered: %s)",
  (delivered) => {
    const pane = viewport(-0.8, 1.25);
    const end = document.createElement("span");
    pane.append(document.createElement("span"), end);
    let maximum = 960.8;
    end.getBoundingClientRect = () => new DOMRect(0, maximum * 1.25, 0, 0);
    vi.spyOn(scrollRange, "clampedTimelineOffset").mockImplementation(
      (_, requested) => Math.min(requested, maximum),
    );
    for (const shrank of [true, false]) {
      maximum = 960.8;
      pane.scrollTop = maximum;
      observeTimelineOffset(pane);
      const stayed = trackTimelineReader(pane);
      if (shrank) maximum = 960;
      pane.scrollTop = 960;
      if (delivered) observeTimelineOffset(pane);
      expect(stayed()).toBe(shrank);
      if (!delivered)
        expect(observeTimelineOffset(pane)).toBeCloseTo(shrank ? 0 : -0.8);
    }
  },
);

test("a stationary reader follows after a native clamp beyond CSSOM rounding at 80%", () => {
  vi.spyOn(window, "devicePixelRatio", "get").mockReturnValue(2);
  const pane = document.createElement("section");
  let height = 602;
  Object.defineProperties(pane, {
    clientHeight: { value: 219 },
    scrollHeight: { get: () => height },
    currentCSSZoom: { value: 0.8 },
  });
  const probe = vi
    .spyOn(scrollRange, "clampedTimelineOffset")
    .mockReturnValue(380);
  pane.scrollTop = 382.5;
  const stayed = trackTimelineReader(pane);
  height = 601;
  pane.scrollTop = 380;
  expect(observeTimelineOffset(pane)).toBe(0);
  expect(probe).toHaveBeenCalledWith(pane, 382.5, "scrollable");
  expect(stayed()).toBe(true);
  pane.scrollTop = 378.75;
  expect(observeTimelineOffset(pane)).toBe(-1.25);
  expect(stayed()).toBe(false);
});

test("keeping a fractional offset still samples the resized range before a clamp", () => {
  const pane = document.createElement("section");
  let height = 600;
  let top = 400.25;
  const write = vi.fn();
  Object.defineProperties(pane, {
    clientHeight: { value: 200 },
    scrollHeight: { get: () => height },
    scrollTop: { get: () => top, set: write },
    currentCSSZoom: { value: 1.25 },
  });
  vi.spyOn(scrollRange, "clampedTimelineOffset").mockReturnValue(400);
  observeTimelineOffset(pane);
  height = 630;
  setTimelineScrollTop(pane, top);
  expect(write).not.toHaveBeenCalled();
  height = 600;
  top = 400;
  expect(observeTimelineOffset(pane)).toBe(0);
  top = 399.75;
  expect(observeTimelineOffset(pane)).toBe(-0.25);
});
