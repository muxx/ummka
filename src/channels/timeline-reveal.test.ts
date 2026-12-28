import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { UnreadReveal } from "./timeline-reveal.ts";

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
  const preference = Object.assign(new EventTarget(), { matches: !reduced });
  vi.stubGlobal("matchMedia", () => preference);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    function (this: Element) {
      if (this === pane) return new DOMRect(0, 0, 390, 500);
      if (this === text) return new DOMRect(0, y, 390, 25);
      return new DOMRect(0, 140, 390, 20);
    },
  );
  const plays: Element[] = [];
  const animations: Animation[] = [];
  for (const node of [pane, marker, ...pane.querySelectorAll("*")]) {
    node.animate = vi.fn(function (this: Element) {
      plays.push(this);
      const animation = { cancel: vi.fn() } as unknown as Animation;
      animations.push(animation);
      return animation;
    });
  }
  let visible = true;
  const effect = new UnreadReveal();
  onTestFinished(() => effect.cancel());
  const reveal = effect.capture(pane, "unread", () => visible);
  return {
    pane,
    preference,
    animations,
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
    expect(
      new UnreadReveal().capture(pane, "unread", () => true),
    ).toBeUndefined();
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

test.each(["running", "finished", "cancelled"])(
  "motion changes only stop running effects (%s)",
  async (state) => {
    const { preference, animations, confirm } = fixture({ thread: true });
    await confirm();
    expect(animations).toHaveLength(2);
    for (const animation of animations) {
      const event = new Event("finish") as AnimationPlaybackEvent;
      if (state === "finished") animation.onfinish?.(event);
      if (state === "cancelled") animation.oncancel?.(event);
    }
    preference.matches = false;
    preference.dispatchEvent(new Event("change"));
    preference.dispatchEvent(new Event("change"));
    for (const animation of animations)
      expect(animation.cancel).toHaveBeenCalledTimes(
        state === "running" ? 1 : 0,
      );
  },
);

test("hide stops every running part of a late reveal", async () => {
  const { confirm, animations } = fixture({ thread: true });
  await confirm();
  expect(animations).toHaveLength(2);
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  document.dispatchEvent(new Event("visibilitychange"));
  for (const animation of animations)
    expect(animation.cancel).toHaveBeenCalledOnce();
});
