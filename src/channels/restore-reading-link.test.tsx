import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { capturePublishedReadingOrigin } from "./published-reading-history.ts";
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

test.each([
  { from: 1.25, to: 1.25, inside: 0, growth: 0, expected: 400 },
  { from: 1, to: 1.25, inside: 310, growth: 0, expected: 400 },
  { from: 1.25, to: 1, inside: 310, growth: 0, expected: 400 },
  { from: 1, to: 1.25, inside: 310, growth: 4, expected: 414 },
])(
  "a link return preserves the source from $from to $to zoom with $growth px of reflow",
  ({ from, to, inside, growth, expected }) => {
    vi.useFakeTimers();
    const { container } = render(
      <div className="thread-feed timeline-scroll">
        <article data-post-id="source">
          <a href="https://example.test/" data-published-link="">
            Source
          </a>
        </article>
      </div>,
    );
    const row = screen.getByRole("article");
    const link = screen.getByRole<HTMLAnchorElement>("link");
    const pane = row.parentElement;
    if (!pane) throw Error("Missing viewport");
    let zoom = from;
    let offset = inside;
    Object.defineProperties(pane, {
      currentCSSZoom: { get: () => zoom },
      clientHeight: { value: 400 },
      scrollHeight: { value: 1200 },
    });
    const box = (top: number, height: number) =>
      new DOMRect(0, top * zoom, 300 * zoom, height * zoom);
    pane.getBoundingClientRect = () => box(0, 400);
    row.getBoundingClientRect = () => box(480 - pane.scrollTop, offset + 40);
    link.getBoundingClientRect = () => box(480 - pane.scrollTop + offset, 20);
    pane.scrollTop = 400;
    const origin = capturePublishedReadingOrigin(link, {
      teamId: "team",
      threadChannelId: "channel",
      threadRootId: "root",
    });
    if (!origin) throw Error("Missing source");
    // Keep the original clipping unless the link moved inside the post.
    pane.scrollTop = 0;
    zoom = to;
    offset += growth;
    const stop = restoreReadingLink({ current: container }, origin, vi.fn());
    vi.advanceTimersToNextFrame();
    expect(pane.scrollTop).toBe(expected);
    expect(document.activeElement).toBe(link);
    stop();
  },
);
