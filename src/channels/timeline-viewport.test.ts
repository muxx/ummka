import { afterEach, expect, test, vi } from "vitest";
import { unreadViewportPosition } from "./live-unread.ts";
import {
  appendedMessagePosition,
  isWithinFollowDistance,
  measureTimeline,
} from "./timeline-viewport.ts";

const platform = vi.hoisted(() => ({ isAndroid: false, isMobile: false }));
vi.mock("../build-platform.ts", () => platform);
afterEach(() => {
  platform.isMobile = false;
  platform.isAndroid = false;
  vi.unstubAllGlobals();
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

test.each([0, 6, 9, 10, 20, 80])(
  "desktop follow and read at %i CSS pixels",
  (distance) => {
    const pane = viewport(distance);
    expect(isWithinFollowDistance(pane)).toBe(distance <= 10);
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
  "Android compares physical pixels at density %i",
  (density) => {
    platform.isAndroid = platform.isMobile = true;
    vi.stubGlobal("devicePixelRatio", density);
    for (const zoom of [1, 1.25]) {
      expect(isWithinFollowDistance(viewport(59 / density / zoom, zoom))).toBe(
        true,
      );
      expect(isWithinFollowDistance(viewport(61 / density / zoom, zoom))).toBe(
        false,
      );
    }
  },
);

test("iOS compares points independently of the Retina scale", () => {
  platform.isMobile = true;
  vi.stubGlobal("devicePixelRatio", 3);
  expect(isWithinFollowDistance(viewport(60))).toBe(true);
  expect(isWithinFollowDistance(viewport(61))).toBe(false);
});

test("only an appended tail can use the visual tolerance", () => {
  const pane = viewport(9);
  const a = { id: "a" },
    b = { id: "b" },
    c = { id: "c" };
  expect(appendedMessagePosition(pane, [a], [a, b], undefined)).toBe("end");
  expect(appendedMessagePosition(viewport(80), [a], [a, b], undefined)).toBe(
    "anchor",
  );
  for (const [before, after] of [
    [[a], [a]],
    [[a, b], [a]],
    [[b], [a, b]],
    [[a], [c]],
    [[a], [{ id: "b", localId: "a" }]],
  ])
    expect(
      appendedMessagePosition(pane, before, after, undefined),
    ).toBeUndefined();
});
