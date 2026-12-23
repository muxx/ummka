import { afterEach, expect, test, vi } from "vitest";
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
