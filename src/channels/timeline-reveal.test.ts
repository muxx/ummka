import { afterEach, expect, test, vi } from "vitest";
import { captureUnreadReveal } from "./timeline-reveal.ts";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

function fixture({ thread = false, reduced = false } = {}) {
  const pane = document.createElement("section");
  const row = document.createElement("article");
  row.dataset.postId = "unread";
  const body = document.createElement("div");
  body.className = "timeline-post-body";
  const text = document.createElement("p");
  const header = document.createElement("header");
  const line = document.createElement("span");
  line.className = "timeline-author-line";
  const author = document.createElement("strong");
  const timestamp = document.createElement("a");
  timestamp.href = "#unread";
  line.append(author, timestamp);
  const menu = document.createElement("button");
  header.append(line, menu);
  body.append(header, text);
  row.append(body);
  if (thread) row.setAttribute("data-continuation", "");
  pane.append(row);
  document.body.append(pane);
  const marker = document.createElement("div");
  marker.setAttribute("data-live-unread", "");
  let y = 202;
  vi.stubGlobal("matchMedia", () => ({ matches: !reduced }));
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    function (this: Element) {
      if (this === pane) return new DOMRect(0, 0, 390, 500);
      if (this === text) return new DOMRect(0, y, 390, 25);
      return new DOMRect(0, 140, 390, 20);
    },
  );
  const plays: Element[] = [];
  for (const node of [pane, marker, ...pane.querySelectorAll("*")]) {
    node.animate = vi.fn(function (this: Element) {
      plays.push(this);
      return {} as Animation;
    });
  }
  let visible = true;
  const reveal = captureUnreadReveal(pane, "unread", () => visible);
  return {
    pane,
    timestamp,
    cover: () => {
      visible = false;
    },
    author,
    marker,
    plays,
    async confirm(move = 0) {
      row.before(marker);
      row.removeAttribute("data-continuation");
      reveal?.();
      y += move;
      await Promise.resolve();
    },
  };
}

test.each([true, false])(
  "only new content fades after layout (thread %s)",
  async (thread) => {
    const { pane, timestamp, author, marker, plays, confirm } = fixture({
      thread,
    });
    pane.scrollTop = 75;
    timestamp.focus();
    await confirm(1);
    expect(plays).toEqual(thread ? [marker, author] : [marker]);
    expect(pane.scrollTop).toBe(75);
    expect(document.activeElement).toBe(timestamp);
    expect(captureUnreadReveal(pane, "unread", () => true)).toBeUndefined();
  },
);

test.each([
  [1, 1, true],
  [1, 1.5, false],
  [1, -2, false],
  [1.25, -1, true],
  [1.25, -1.015625, false],
  [1.25, 1.25, false],
] as const)(
  "at zoom %s a %s CSS px shift allows the fade: %s",
  async (zoom, shift, allowed) => {
    const { pane, plays, confirm } = fixture();
    Object.defineProperty(pane, "currentCSSZoom", { value: zoom });
    await confirm(shift);
    expect(plays).toHaveLength(allowed ? 1 : 0);
  },
);

test.each(["reduced", "hidden", "covered", "moved", "unmounted"])(
  "skip a late reveal when %s",
  async (mode) => {
    const { pane, plays, confirm, cover } = fixture({
      reduced: mode === "reduced",
    });
    if (mode === "covered") cover();
    if (mode === "hidden")
      vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    if (mode === "unmounted") pane.remove();
    await confirm(mode === "moved" ? 20 : 0);
    expect(plays).toHaveLength(0);
  },
);
