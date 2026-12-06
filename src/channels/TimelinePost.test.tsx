import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { LocalPost } from "../mattermost/local-history.ts";
import { PublishedLinkNavigation } from "./PublishedPostLink.tsx";
import { TimelinePost } from "./TimelinePost.tsx";

const reply: LocalPost = {
  id: "r".repeat(26),
  channelId: "releases",
  rootId: "root",
  userId: "vera",
  createAt: Date.UTC(2026, 10, 19, 0, 0, 20),
  updateAt: Date.UTC(2026, 10, 19, 0, 0, 20),
  editAt: 0,
  hashtags: "",
  isPinned: false,
  type: "",
  message: "Checked the log.",
  messageSource: null,
};

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test.each([
  ["en", "12:00 AM"],
  ["ru", "0:00"],
] as const)(
  "preserves the full %s timestamp in a continuation",
  (locale, label) => {
    const time = new Intl.DateTimeFormat(locale, {
      hour: "numeric",
      minute: "2-digit",
      timeZone: "UTC",
    });
    const titleDate = new Intl.DateTimeFormat(locale, {
      weekday: "long",
      day: "numeric",
      month: "long",
      timeZone: "UTC",
    });
    const { getByRole } = render(
      <PublishedLinkNavigation.Provider
        value={{ serverUrl: "https://chat.example.test", open: vi.fn() }}
      >
        <TimelinePost
          post={reply}
          author={() => ({ name: "Vera" })}
          continuation
          inThread
          locale={locale}
          time={time}
          titleDate={titleDate}
        />
      </PublishedLinkNavigation.Provider>,
    );
    const link = getByRole("link", { name: label });
    const clock = link.closest(".timeline-continuation-time");
    if (!clock) throw Error("Missing the continuation timestamp");
    expect(clock.hasAttribute("data-timestamp-focused")).toBe(false);
    fireEvent.focus(link);
    expect(clock.hasAttribute("data-timestamp-focused")).toBe(true);
    fireEvent.blur(link);
    expect(clock.hasAttribute("data-timestamp-focused")).toBe(false);
    expect(clock.getAttribute("datetime")).toBe("2026-11-19T00:00:20.000Z");
    expect(clock.getAttribute("data-tooltip")).toBe(
      `${titleDate.format(reply.createAt)}, ${time.format(reply.createAt)}`,
    );
  },
);
