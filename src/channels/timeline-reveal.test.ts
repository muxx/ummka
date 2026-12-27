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
  const author = document.createElement("span");
  author.className = "timeline-author-line";
  const menu = document.createElement("button");
  header.append(author, menu);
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
  const reveal = captureUnreadReveal(pane, "unread");
  return {
    pane,
    menu,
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
  "only new content fades after layout at fractional scale (thread %s)",
  async (thread) => {
    const { pane, menu, author, marker, plays, confirm } = fixture({ thread });
    pane.scrollTop = 75;
    menu.focus();
    await confirm(1.25);
    expect(plays).toEqual(thread ? [marker, author] : [marker]);
    expect(pane.scrollTop).toBe(75);
    expect(document.activeElement).toBe(menu);
    expect(captureUnreadReveal(pane, "unread")).toBeUndefined();
  },
);

test.each(["reduced", "hidden", "moved", "unmounted"])(
  "skip a late reveal when %s",
  async (mode) => {
    const { pane, plays, confirm } = fixture({ reduced: mode === "reduced" });
    if (mode === "hidden")
      vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    if (mode === "unmounted") pane.remove();
    await confirm(mode === "moved" ? 20 : 0);
    expect(plays).toHaveLength(0);
  },
);
