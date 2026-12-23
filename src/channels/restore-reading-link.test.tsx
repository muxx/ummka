import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { restoreReadingLink } from "./restore-reading-link.ts";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test.each(["cancel", "resize", "still limited"])(
  "a reading return at the end of a clipped thread waits at most one frame for resize (%s)",
  (outcome) => {
    vi.useFakeTimers();
    const { container } = render(
      <div className="timeline-frame">
        <div className="thread-feed">
          <article data-post-id="reply">
            <a data-published-link="" href="https://example.test/">
              Source
            </a>
          </article>
        </div>
      </div>,
    );
    const link = screen.getByRole("link");
    const row = screen.getByRole("article");
    const pane = row.parentElement;
    const frame = pane?.parentElement;
    if (!frame || !pane) throw Error("Missing thread viewport");
    vi.spyOn(frame, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 400, 300),
    );
    vi.spyOn(pane, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 400, 350),
    );
    vi.spyOn(link, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 310, 100, 20),
    );
    const limit = vi
      .spyOn(pane, "scrollTop", "set")
      .mockImplementation(() => {});
    const landed = vi.fn();
    const stop = restoreReadingLink(
      { current: container },
      {
        teamId: "team",
        channelId: "channel",
        rootId: "root",
        postId: "reply",
        link: { href: "https://example.test/", occurrence: 0 },
        reading: { atBottom: false, top: 0, anchors: [] },
      },
      landed,
    );
    vi.advanceTimersToNextFrame();
    expect(limit).toHaveBeenCalledWith(30);
    expect(landed).not.toHaveBeenCalled();
    if (outcome === "cancel") stop();
    if (outcome === "resize") limit.mockRestore();
    vi.advanceTimersToNextFrame();
    if (outcome === "cancel") {
      expect(landed).not.toHaveBeenCalled();
      expect(document.activeElement).not.toBe(link);
      return;
    }
    expect(pane.scrollTop).toBe(outcome === "resize" ? 30 : 0);
    expect(landed).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(link);
    expect(row.hasAttribute("data-post-arrival")).toBe(true);
    stop();
    expect(row.hasAttribute("data-post-arrival")).toBe(false);
  },
);

test("a link return restores the source offset in a zoomed feed", () => {
  vi.useFakeTimers();
  const { container } = render(
    <div className="thread-feed">
      <article data-post-id="source">
        <a href="https://example.test/" data-published-link="">
          Source
        </a>
      </article>
    </div>,
  );
  const row = screen.getByRole("article");
  const link = screen.getByRole("link");
  const pane = row.parentElement;
  if (!pane) throw Error("Missing viewport");
  Object.defineProperties(pane, {
    currentCSSZoom: { value: 1.25 },
    clientHeight: { value: 400 },
    scrollHeight: { value: 1200 },
  });
  pane.getBoundingClientRect = () => new DOMRect(0, 0, 400, 500);
  row.getBoundingClientRect = () =>
    new DOMRect(0, 600 - pane.scrollTop * 1.25, 300, 50);
  link.getBoundingClientRect = row.getBoundingClientRect;
  const stop = restoreReadingLink(
    { current: container },
    {
      teamId: "team",
      channelId: "channel",
      rootId: "root",
      postId: "source",
      link: { href: "https://example.test/", occurrence: 0 },
      reading: {
        atBottom: false,
        top: 0,
        anchors: [{ id: "source", offset: 100, published: true }],
      },
    },
    vi.fn(),
  );
  vi.advanceTimersToNextFrame();
  expect(pane.scrollTop).toBe(400);
  expect(document.activeElement).toBe(link);
  stop();
});
