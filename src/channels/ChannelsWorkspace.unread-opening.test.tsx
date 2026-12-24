import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { expect, test, vi } from "vitest";
import {
  foreign,
  inboxItem,
  localRoot,
  reply,
  userId,
} from "./workspace-thread.test-utils.ts";
import {
  deferred,
  inboxRow,
  mount,
} from "./workspace-thread-mount.test-utils.tsx";

async function openSavedThread(
  entry: "inbox" | "channel",
  history: "earlier" | "pending" | "old end" | "covered" | "covered pending",
  options: {
    ownLast?: boolean;
    rootGate?: Promise<void>;
    older?: Promise<void>;
  } = {},
) {
  const account = mount(true, true);
  const earlier = history === "earlier";
  const parent = entry === "inbox" ? inboxRow(account) : localRoot();
  if (options.rootGate) {
    const lookup = account.readPostAnchor.getMockImplementation();
    if (!lookup) throw new Error("Missing root lookup");
    account.readPostAnchor.mockImplementation(async (...args) => {
      await options.rootGate;
      return lookup(...args);
    });
  }
  const saved = Array.from({ length: 8 }, (_, i) => ({
    ...reply,
    id: (i + 1).toString().padStart(26, "0"),
    channelId: parent.channelId,
    rootId: parent.id,
    createAt: 200 + i,
    updateAt: 200 + i,
    userId: foreign,
    message: `Saved reply ${i + 1}`,
    messageSource: null,
  }));
  const last = saved[7];
  const next = {
    ...last,
    id: reply.id,
    createAt: 208,
    updateAt: 208,
    message: "New reply",
  };
  if (options.ownLast) last.userId = userId;
  const coveredPending = history === "covered pending";
  const mark = {
    ...inboxItem(parent),
    replyCount: 9,
    unreadReplies: coveredPending ? 2 : 1,
    lastViewedAt: earlier
      ? 190
      : options.ownLast || coveredPending
        ? saved[6].createAt
        : last.createAt,
    lastReplyAt: next.createAt,
  };
  account.readFollowedThreads.mockResolvedValue({
    items: [mark],
    nextBefore: null,
  });
  account.readFollowedThreadState.mockResolvedValue({
    ...mark,
    following: true,
  });
  const pending = deferred<void>();
  let received = history === "covered";
  account.readThreadWindow.mockImplementation(async () => ({
    kind: "ready",
    root: parent,
    replies: received ? [...saved, next] : saved,
    up:
      earlier && !received
        ? { kind: "remote", cursor: saved[0] }
        : { kind: "end" },
    down:
      received || history === "old end"
        ? { kind: "end" }
        : { kind: "pendingTail", cursor: last },
  }));
  account.readThreadPage.mockImplementation(
    async ({ direction, cursor, fromCreateAt }) => {
      if (direction === "up" && options.older) await options.older;
      else if (!options.rootGate || direction === "down") await pending.promise;
      if (direction === "down") received = true;
      const bound = cursor?.createAt ?? fromCreateAt;
      const rows = [...saved, next].filter(
        (row) =>
          bound === undefined ||
          (direction === "up" ? row.createAt < bound : row.createAt > bound),
      );
      if (direction === "up") rows.reverse();
      return {
        kind: "page",
        root: {
          ...parent,
          rootId: "",
          messageSource: undefined,
          isFollowing: true,
        },
        replies: rows.map((row) => ({ ...row, messageSource: undefined })),
        next: null,
      };
    },
  );
  fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
  const row = await screen.findByRole("button", {
    name: entry === "inbox" ? /Review this build/ : /Original question/,
  });
  if (entry === "inbox") fireEvent.click(row);
  else {
    fireEvent.click(screen.getByRole("button", { name: "General" }));
    fireEvent.click(
      await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
    );
  }
  const pane = within(
    await screen.findByRole("complementary", { name: "Thread" }),
  );
  await pane.findByText(last.message);
  return { account, pane, mark, pending, next };
}

test.each(["inbox", "channel"] as const)(
  "opening from %s checks the unread boundary without a transient gap",
  async (entry) => {
    const { account, pane, mark, pending, next } = await openSavedThread(
      entry,
      entry === "inbox" ? "earlier" : "pending",
    );
    await waitFor(() =>
      expect(account.readThreadPage).toHaveBeenCalledTimes(2),
    );
    expect(pane.queryByText(/Later replies/)).toBeNull();
    const forward = account.readThreadPage.mock.calls
      .map(([q]) => q)
      .filter((q) => q.direction === "down");
    expect(forward).toMatchObject([{ fromCreateAt: mark.lastViewedAt }]);
    expect(account.markFollowedThreadRead).not.toHaveBeenCalled();
    await act(async () => pending.resolve());
    await pane.findByText(next.message);
    expect(pane.queryByText(/Later replies/)).toBeNull();
  },
);

test("a visible older edge cannot start a forward read before root confirmation", async () => {
  const root = deferred<void>();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(private callback: IntersectionObserverCallback) {}
      observe(target: Element) {
        if (target.getAttribute("data-thread-edge") !== "up") return;
        this.callback(
          [{ target, isIntersecting: true } as IntersectionObserverEntry],
          this as unknown as IntersectionObserver,
        );
      }
      disconnect() {}
    },
  );
  try {
    const { account, mark, pending, pane, next } = await openSavedThread(
      "inbox",
      "earlier",
      { rootGate: root.promise },
    );
    expect(account.readPostAnchor).toHaveBeenCalled();
    const forward = () =>
      account.readThreadPage.mock.calls
        .map(([q]) => q)
        .filter((q) => q.direction === "down");
    expect(forward()).toEqual([]);
    await act(async () => root.resolve());
    await waitFor(() =>
      expect(forward()).toMatchObject([{ fromCreateAt: mark.lastViewedAt }]),
    );
    expect(pane.queryByText(/Later replies/)).toBeNull();
    await act(async () => pending.resolve());
    await pane.findByText(next.message);
  } finally {
    vi.unstubAllGlobals();
  }
});

test.each([
  { entry: "inbox", history: "old end", ownLast: true },
  { entry: "channel", history: "pending", ownLast: true },
  { entry: "channel", history: "pending", ownLast: true, olderFirst: true },
  { entry: "inbox", history: "old end", scroll: true },
  { entry: "inbox", history: "old end" },
  { entry: "inbox", history: "pending" },
  { entry: "channel", history: "pending" },
] as const)(
  "shows the last saved reply while the unread reply is missing %j",
  async ({
    entry,
    history,
    scroll = false,
    ownLast = false,
    olderFirst = false,
  }) => {
    const height = vi
      .spyOn(Element.prototype, "scrollHeight", "get")
      .mockImplementation(function (this: Element) {
        return this.matches(".thread-feed") ? 1200 : 0;
      });
    const client = vi
      .spyOn(Element.prototype, "clientHeight", "get")
      .mockImplementation(function (this: Element) {
        return this.matches(".thread-feed") ? 300 : 0;
      });
    try {
      const older = olderFirst ? deferred<void>() : undefined;
      const { account, pane, pending, next } = await openSavedThread(
        entry,
        history,
        { ownLast, older: older?.promise },
      );
      await waitFor(() => expect(account.readThreadPage).toHaveBeenCalled());
      const feed = pane.getByLabelText("Replies");
      expect(feed.scrollTop).toBe(1200);
      if (older) {
        expect(account.readThreadPage).toHaveBeenCalledTimes(2);
        // The start of a long final reply is above the viewport.
        const last = pane.getByText("Saved reply 8").closest("article");
        if (!last) throw new Error("Missing saved reply");
        vi.spyOn(last, "getBoundingClientRect").mockReturnValue(
          new DOMRect(0, -126, 400, 426),
        );
        await act(async () => older.resolve());
        expect(feed.scrollTop).toBe(1200);
      }
      if (scroll) {
        fireEvent.wheel(feed, { deltaY: -150 });
        feed.scrollTop = 710;
        fireEvent.scroll(feed);
      }
      expect(
        pane.queryByRole("separator", { name: "Unread replies" }),
      ).toBeNull();
      expect(account.markFollowedThreadRead).not.toHaveBeenCalled();
      await act(async () => pending.resolve());
      await pane.findByText(next.message);
      await pane.findByRole("separator", { name: "Unread replies" });
      if (scroll) expect(feed.scrollTop).toBe(710);
    } finally {
      client.mockRestore();
      height.mockRestore();
    }
  },
);

test.each([
  { entry: "inbox", history: "covered" },
  { entry: "channel", history: "covered" },
  { entry: "inbox", history: "covered pending" },
  { entry: "channel", history: "covered pending" },
] as const)(
  "keeps the saved unread divider while checking the tail %j",
  async ({ entry, history }) => {
    const { account, pane, pending, next } = await openSavedThread(
      entry,
      history,
    );
    await waitFor(() => expect(account.readThreadPage).toHaveBeenCalled());
    expect(pane.getByText("Saved reply 8")).toBeTruthy();
    expect(Boolean(pane.queryByText(next.message))).toBe(history === "covered");
    const marker = pane.getByRole("separator", { name: "Unread replies" });
    expect(account.markFollowedThreadRead).not.toHaveBeenCalled();
    await act(async () => pending.resolve());
    await pane.findByText(next.message);
    expect(pane.getByRole("separator", { name: "Unread replies" })).toBe(
      marker,
    );
  },
);
