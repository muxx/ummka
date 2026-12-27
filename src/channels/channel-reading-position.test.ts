import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { ChannelReadingPosition } from "./channel-reading-position.ts";
import * as scrollRange from "./timeline-scroll-range.ts";
import { setTimelineScrollTop } from "./timeline-viewport.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

const live = { historical: false, viewportChanged: false, centering: false };

test.each([1, 1.25])(
  "a correction before scroll preserves the reader's direction exactly once at zoom %s",
  (zoom) => {
    const pane = document.createElement("section");
    const row = document.createElement("article");
    row.dataset.postId = "visible";
    pane.append(row);
    let growth = 0;
    Object.defineProperties(pane, {
      clientHeight: { value: 300 },
      scrollHeight: { get: () => 800 + growth },
      currentCSSZoom: { value: zoom },
    });
    vi.spyOn(scrollRange, "clampedTimelineOffset").mockImplementation(
      (_, top) => Math.min(top, 500 + growth),
    );
    pane.getBoundingClientRect = () => new DOMRect(0, 0, 400, 300 * zoom);
    row.getBoundingClientRect = () =>
      new DOMRect(0, (550 + growth - pane.scrollTop) * zoom, 400, 40 * zoom);

    const position = new ChannelReadingPosition();
    setTimelineScrollTop(pane, 500);
    position.remember(pane, live);
    expect(position.beforeLayout(pane, live).place).toBeNull();

    // A physical pixel at 2x density. React commits before the scroll event.
    const step = 1 / (2 * zoom);
    pane.scrollTop -= step;
    const before = position.beforeLayout(pane, live);
    const offset = row.getBoundingClientRect().top;
    growth = 32;
    position.restore(pane, before);
    position.remember(pane, live);
    expect(row.getBoundingClientRect().top).toBeCloseTo(offset);
    expect(position.readScroll(pane)?.movement).toBeCloseTo(-step);
    expect(position.readScroll(pane)?.movement).toBe(0);

    // Rejoining the end permits the next resize to follow it again.
    pane.scrollTop = 500 + growth;
    expect(position.readScroll(pane)?.movement).toBeCloseTo(step);
    position.remember(pane, live, "scroll");
    growth += 4;
    expect(position.forContentResize(pane, true)?.place).toBeNull();
    expect(position.forContentResize(pane, false)).toBeUndefined();
  },
);

test.each([false, true])(
  "a channel under a side thread keeps the same slice through zoom and reset (card: %s)",
  (card) => {
    const pane = document.createElement("section");
    const row = document.createElement("article");
    row.dataset.postId = "reading";
    pane.append(row);
    document.body.append(pane);
    onTestFinished(() => pane.remove());
    let zoom = 1;
    let above = 811;
    let inside = 320;
    let top = 1264;
    Object.defineProperties(pane, {
      clientHeight: { value: 490 },
      scrollHeight: { value: 2400 },
      currentCSSZoom: { get: () => zoom },
      scrollTop: {
        get: () => top,
        set: (value: number) => {
          top = Math.round(value * zoom) / zoom;
        },
      },
    });
    const rect = (start: number, height: number) =>
      new DOMRect(0, (116 + start) * zoom, 640 * zoom, height * zoom);
    pane.getBoundingClientRect = () => rect(0, 490);
    row.getBoundingClientRect = () => rect(above - top, 808);
    if (card) {
      row.innerHTML =
        '<div class="timeline-post-body"><div class="published-post-cards"><div data-published-card-origin><div data-published-card><div data-published-card-part="body"></div></div></div></div></div>';
      const content = row.querySelector("[data-published-card-part]");
      const parent = content?.parentElement;
      if (!content || !parent) throw Error("Missing card");
      content.getBoundingClientRect = () => rect(above + inside - top, 180);
      parent.getBoundingClientRect = content.getBoundingClientRect;
    }
    const position = new ChannelReadingPosition();
    setTimelineScrollTop(pane, top);
    position.remember(pane, live, "scroll");
    for (const scale of [1.25, 1, 0.8, 0.9, 1.1, 1.25, 1]) {
      zoom = scale;
      pane.scrollTop = top;
      if (position.readScroll(pane)?.changed)
        position.remember(pane, live, "scroll");
      const reading = position.beforeLayout(pane, live);
      above = scale === 1 ? 811 : 836;
      inside = scale === 1 ? 320 : 340;
      position.restore(pane, reading);
      position.remember(pane, live);
      const slice = above - top + (card ? inside : 0);
      expect(Math.abs(slice - (card ? -133 : -453))).toBeLessThan(1.5);
    }
  },
);

test("zoom rounding keeps the anchor without masking the next physical pixel", () => {
  const pane = document.createElement("section");
  let zoom = 1.25;
  Object.defineProperties(pane, {
    clientHeight: { value: 490 },
    scrollHeight: { value: 2400 },
    currentCSSZoom: { get: () => zoom },
  });
  const position = new ChannelReadingPosition();
  setTimelineScrollTop(pane, 1172.8);
  position.remember(pane, live, "scroll");
  zoom = 1;
  pane.scrollTop = 1173;
  expect(position.readScroll(pane)).toBeUndefined();
  pane.scrollTop -= 0.5;
  expect(position.readScroll(pane)).toEqual({ movement: -0.5, changed: true });
  position.remember(pane, live, "scroll");
  zoom = 1.25;
  position.remember(pane, live);
  pane.scrollTop -= 0.4;
  expect(position.readScroll(pane)?.movement).toBeCloseTo(-0.4);
  position.remember(pane, live, "scroll");
  zoom = 1;
  pane.scrollTop += 12;
  expect(position.readScroll(pane)).toEqual({ movement: 12, changed: true });
});

test.each([1, 1.25])(
  "restoring a missing channel anchor leaves native overscroll alone at zoom %s",
  (zoom) => {
    const pane = document.createElement("section");
    const position = new ChannelReadingPosition();
    let top = 0;
    const write = vi.fn((value: number) => {
      top = Math.max(0, value);
    });
    Object.defineProperties(pane, {
      clientHeight: { value: 320 },
      scrollHeight: { value: 960 },
      currentCSSZoom: { value: zoom },
      scrollTop: { get: () => top, set: write },
    });
    position.remember(pane, live);
    position.readScroll(pane);
    top = -12.5;
    const restore = (target: number) =>
      position.restore(pane, {
        place: { atBottom: false, top: target, anchors: [] },
      });
    restore(top);
    expect(write).not.toHaveBeenCalled();
    expect(pane.scrollTop).toBe(-12.5);
    expect(position.readScroll(pane)?.movement).toBe(-12.5);
    expect(position.readScroll(pane)?.movement).toBe(0);
    // A real correction still goes through the browser, even below one pixel.
    const step = 1 / (2 * zoom);
    restore(top + step);
    expect(write).toHaveBeenCalledExactlyOnceWith(-12.5 + step);
    expect(pane.scrollTop).toBe(0);
    expect(position.readScroll(pane)?.movement).toBe(0);
  },
);

test.each([
  [300, false],
  [900, false],
  [300, true],
  [900, true],
] as const)(
  "opening the last local unread post follows only a live refresh (height %i, historical %s)",
  (height, historical) => {
    const pane = document.createElement("section");
    const row = document.createElement("article");
    row.dataset.postId = "last";
    pane.append(row);
    let extent = height;
    let top = Math.max(0, extent - 400);
    Object.defineProperties(pane, {
      clientHeight: { value: 400 },
      scrollHeight: { get: () => extent },
      scrollTop: {
        get: () => top,
        set: (value: number) => {
          top = Math.max(0, Math.min(value, extent - 400));
        },
      },
    });
    pane.getBoundingClientRect = () => new DOMRect(0, 0, 400, 400);
    row.getBoundingClientRect = () =>
      new DOMRect(0, height - 90 - top, 400, 90);
    const position = new ChannelReadingPosition();
    position.rememberOpening(pane, live, "last");
    const previous = top;
    const saved = position.beforeLayout(pane, live, historical);
    extent += 1200;
    position.restore(pane, saved);
    expect(top).toBe(historical ? previous : extent - 400);
  },
);

test("a hidden channel retains its opening row until the divider commit", () => {
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  const pane = document.createElement("section");
  Object.defineProperties(pane, {
    clientHeight: { value: 400 },
    scrollHeight: { value: 1800 },
  });
  pane.getBoundingClientRect = () => new DOMRect(0, 0, 400, 400);
  const position = new ChannelReadingPosition();
  let divider = 0;
  for (const id of ["mine", "unread"]) {
    const row = document.createElement("article");
    row.dataset.postId = id;
    row.getBoundingClientRect = () =>
      new DOMRect(
        0,
        (id === "mine" ? 800 : 1000 + divider) - pane.scrollTop,
        400,
        200,
      );
    pane.append(row);
  }
  setTimelineScrollTop(pane, 880);
  position.rememberOpening(pane, live, "unread");
  const before = position.beforeLayout(pane, live);
  divider = 25;
  position.restore(pane, before);
  expect(pane.scrollTop).toBe(905);
  pane.scrollTop = 850;
  expect(position.beforeLayout(pane, live).place?.anchors[0]?.id).toBe("mine");
});
