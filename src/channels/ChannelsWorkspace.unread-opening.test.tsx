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
  history: "earlier" | "pending" | "old end" | "covered",
  options: {
    ownLast?: boolean;
    twoUnread?: boolean;
    newerLocalTail?: boolean;
    rootGate?: Promise<void>;
    older?: Promise<void>;
    retryTail?: Promise<void>;
    queued?: boolean;
    checkingTail?: boolean;
  } = {},
) {
  const account = mount(true, true);
  const earlier = history === "earlier";
  const parent = entry === "inbox" ? inboxRow(account) : localRoot();
  if (options.queued) {
    account.readPendingPosts.mockImplementation(async ({ rootId }) =>
      rootId === parent.id
        ? [
            {
              pendingId: "queued-local-reply",
              channelId: parent.channelId,
              rootId,
              sequence: 1,
              createdAt: 350,
              previousLogin: false,
              attempt: 1,
              refusal: null,
              confirmedPostId: null,
              files: [],
              message: "Queued local reply",
            },
          ]
        : [],
    );
  }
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

  const mark = {
    ...inboxItem(parent),
    replyCount: 9,
    unreadReplies: options.twoUnread ? 2 : 1,
    lastViewedAt: earlier
      ? 190
      : options.ownLast || options.twoUnread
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
  const olderReply = {
    ...saved[0],
    id: "p".repeat(26),
    message: "Earlier reply",
    createAt: 199,
    updateAt: 199,
  };
  let failedTail = false;
  let receivedOlder = false;
  let received = history === "covered";
  let checkingTail = options.checkingTail;
  account.readThreadWindow.mockImplementation(async () => ({
    kind: "ready",
    root: parent,
    replies: [
      ...(receivedOlder ? [olderReply] : []),
      ...saved,
      ...(received ? [next] : []),
    ],
    up:
      (earlier || options.rootGate) && !receivedOlder && !received
        ? { kind: "remote", cursor: saved[0] }
        : { kind: "end" },
    down:
      (received && !checkingTail) || history === "old end"
        ? { kind: "end" }
        : { kind: "pendingTail", cursor: last },
  }));
  account.readThreadPage.mockImplementation(
    async ({ direction, cursor, fromCreateAt }) => {
      if (direction === "up" && options.older) await options.older;
      else if (!options.rootGate || direction === "down") await pending.promise;
      if (direction === "down" && options.retryTail) {
        if (!failedTail) {
          failedTail = true;
          throw Error("Offline");
        }
        await options.retryTail;
      }
      if (direction === "down") {
        received = true;
        checkingTail = false;
      }
      const bound = cursor?.createAt ?? fromCreateAt;
      const rows = (options.newerLocalTail ? saved : [...saved, next]).filter(
        (row) =>
          bound === undefined ||
          (direction === "up" ? row.createAt < bound : row.createAt > bound),
      );
      if (direction === "up") {
        rows.reverse();
        if (options.rootGate && !earlier) {
          rows.push(olderReply);
          receivedOlder = true;
        }
      }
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

test.each(["earlier", "old end"] as const)(
  "visible edges wait for cursor selection but not for each other (%s)",
  async (history) => {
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
        history,
        { rootGate: root.promise },
      );
      expect(account.readPostAnchor).toHaveBeenCalled();
      const forward = () =>
        account.readThreadPage.mock.calls
          .map(([q]) => q)
          .filter((q) => q.direction === "down");
      expect(account.readThreadPage).not.toHaveBeenCalled();
      await act(async () => root.resolve());
      if (history === "earlier") {
        await waitFor(() =>
          expect(forward()).toMatchObject([
            { fromCreateAt: mark.lastViewedAt },
          ]),
        );
      } else {
        await pane.findByText("Earlier reply");
        expect(forward()).toMatchObject([{ cursor: { createAt: 206 } }]);
        expect(pane.queryByText(next.message)).toBeNull();
      }
      expect(pane.queryByText(/Later replies/)).toBeNull();
      await act(async () => pending.resolve());
      await pane.findByText(next.message);
    } finally {
      vi.unstubAllGlobals();
    }
  },
);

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
  { entry: "inbox", history: "pending" },
  { entry: "channel", history: "pending" },
] as const)(
  "keeps the saved unread divider while checking the tail %j",
  async ({ entry, history }) => {
    const { account, pane, pending, next } = await openSavedThread(
      entry,
      history,
      { twoUnread: history === "pending" },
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

test.each(
  (["inbox", "channel"] as const).flatMap((entry) =>
    [false, true].flatMap((newerLocalTail) =>
      [false, true].map((scroll) => ({ entry, newerLocalTail, scroll })),
    ),
  ),
)(
  "a long reply discovered during saved end verification keeps the first unread visible %j",
  async ({ entry, newerLocalTail, scroll }) => {
    const { account, pane, pending, next } = await openSavedThread(
      entry,
      "old end",
      { twoUnread: true, newerLocalTail },
    );
    await waitFor(() => expect(account.readThreadPage).toHaveBeenCalled());
    const feed = pane.getByLabelText("Replies");
    const marker = pane.getByRole("separator", { name: "Unread replies" });
    Object.defineProperty(feed, "scrollHeight", {
      get: () =>
        feed.textContent?.includes(next.message) ? 2000 : scroll ? 1200 : 0,
    });
    if (scroll) {
      Object.defineProperty(feed, "clientHeight", { value: 300 });
      fireEvent.wheel(feed, { deltaY: -30 });
      feed.scrollTop = 870;
      fireEvent.scroll(feed);
    }
    const top = feed.scrollTop;
    expect(account.markFollowedThreadRead).not.toHaveBeenCalled();
    await act(async () => pending.resolve());
    await pane.findByText(next.message);
    expect(feed.scrollTop).toBe(top);
    expect(pane.getByRole("separator", { name: "Unread replies" })).toBe(
      marker,
    );
  },
);

test.each(["inbox", "channel"] as const)(
  "unchanged end verification keeps a manual one-pixel offset from %s",
  async (entry) => {
    const { account, pane, pending } = await openSavedThread(entry, "covered");
    await waitFor(() => expect(account.readThreadPage).toHaveBeenCalled());
    const feed = pane.getByLabelText("Replies");
    Object.defineProperties(feed, {
      clientHeight: { value: 300 },
      scrollHeight: { value: 1200 },
    });
    fireEvent.wheel(feed, { deltaY: -1 });
    feed.scrollTop = 899;
    fireEvent.scroll(feed);
    expect(feed.scrollTop).toBe(899);
    await act(async () => pending.resolve());
    expect(feed.scrollTop).toBe(899);
  },
);

test.each([false, true])(
  "a failed pending tail keeps its boundary throughout an explicit retry (queued reply: %s)",
  async (queued) => {
    const retry = deferred<void>();
    const { account, pane, pending, next } = await openSavedThread(
      "channel",
      "pending",
      {
        twoUnread: true,
        queued,
        retryTail: retry.promise,
      },
    );
    expect(pane.queryByText("Loading messages…")).toBeNull();
    await act(async () => pending.resolve());
    const action = await pane.findByRole("button", { name: /Try again/ });
    const edge = action.closest<HTMLElement>('[data-thread-edge="down"]');
    if (!edge) throw Error("Missing failed edge");
    const status = within(edge).getByRole("status");
    action.focus();
    await act(async () => {
      fireEvent.click(action, { detail: 0 });
    });
    expect(
      pane.getByText("Loading messages…").closest("[data-thread-edge]"),
    ).toBe(edge);
    expect(edge.querySelector('[role="status"]')).toBe(status);
    expect(document.activeElement === edge).toBe(true);
    if (queued) {
      expect(
        edge.compareDocumentPosition(pane.getByText("Queued local reply")) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      account.readPendingPosts.mockResolvedValue([]);
      await act(async () => fireEvent.focus(window));
      expect(pane.queryByText("Queued local reply")).toBeNull();
      expect(edge.isConnected).toBe(true);
      expect(document.activeElement === edge).toBe(true);
      expect(within(edge).getByRole("status")).toBe(status);
      expect(within(edge).getByText("Loading messages…")).toBeTruthy();
    }
    await act(async () => retry.resolve());
    await pane.findByText(next.message);
    expect(pane.queryByText("Loading messages…")).toBeNull();
  },
);

test.each([
  { first: "up", zoom: 1.25, gap: 24, clipped: true },
  { first: "up", zoom: 1, gap: 19 },
  { first: "down", zoom: 1, gap: 19 },
  { first: "up", zoom: 1.25, gap: 24, legacy: true },
  { first: "down", zoom: 1.25, gap: 24, legacy: true },
  { first: "up", zoom: 1.25, gap: 24 },
  { first: "down", zoom: 1.25, gap: 24 },
  { first: "up", zoom: 1.25, gap: 24, height: 260 },
  { first: "down", zoom: 1.25, gap: 24, height: 260 },
  { first: "up", zoom: 1, gap: 19, height: 115 },
  { first: "down", zoom: 1, gap: 19, height: 115 },
])(
  "the first saved unread reply lands on the same line %j",
  async ({
    first,
    zoom,
    gap,
    height = 460,
    legacy = false,
    clipped = false,
  }) => {
    const older = deferred<void>();
    const { account, pane, pending } = await openSavedThread(
      "inbox",
      "earlier",
      { older: older.promise },
    );
    await waitFor(() =>
      expect(account.readThreadPage).toHaveBeenCalledTimes(2),
    );
    const feed = pane.getByLabelText("Replies");
    let top = 0;
    Object.defineProperties(feed, {
      clientHeight: { value: height },
      // Confirmation removes a pending footer. The true end is one pixel
      // beyond the new reported range, which equals the preview offset.
      scrollHeight: {
        get: () =>
          clipped && feed.querySelector("[data-live-unread]")
            ? height + 46
            : 1400,
      },
      scrollTop: {
        get: () => top,
        set: (value: number) => {
          top = clipped ? Math.min(value, 47) : value;
        },
      },
      currentCSSZoom: { value: legacy ? undefined : zoom },
      offsetWidth: { value: 400 },
    });
    if (legacy && feed.parentElement)
      feed.parentElement.style.zoom = String(zoom);
    const firstRow = () => {
      const row = pane.getByText("Saved reply 1").closest("article");
      if (!row) throw Error("Missing first reply");
      return row;
    };
    const bounds = Element.prototype.getBoundingClientRect;
    const geometry = vi
      .spyOn(Element.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: Element) {
        const rect = (top: number, height: number) =>
          new DOMRect(0, top * zoom, 400 * zoom, height * zoom);
        if (this === feed) return rect(0, height);
        if (this.matches(".timeline-day")) return rect(0, 38);
        if (this.matches("[data-live-unread]"))
          return rect(170 - feed.scrollTop, gap);
        if (
          this.matches("article") &&
          this.textContent?.includes("Saved reply 1")
        ) {
          const y = feed.querySelector("[data-live-unread]") ? 170 + gap : 110;
          return rect(y - feed.scrollTop, 53);
        }
        return bounds.call(this);
      });
    const line = Math.min(64, height / 5);
    try {
      await act(async () => (first === "up" ? older : pending).resolve());
      expect(feed.querySelector("[data-live-unread]")).toBeNull();
      if (first === "up")
        expect(firstRow().getBoundingClientRect().top / zoom).toBe(line);
      await act(async () => (first === "up" ? pending : older).resolve());
      const divider = feed.querySelector("[data-live-unread]");
      expect(divider?.getBoundingClientRect().top).toBeGreaterThanOrEqual(
        38 * zoom,
      );
      expect(firstRow().getBoundingClientRect().top / zoom).toBe(
        clipped ? 170 + gap - 47 : Math.max(line, 38 + gap),
      );
    } finally {
      geometry.mockRestore();
    }
  },
);

test.for([
  "automatic",
  "manual",
  "before scroll",
  "hidden",
  "hidden after input",
  "deferred",
  "deferred after input",
])(
  "a clipped unread reply remains reachable as saved history grows (%s)",
  async (input, { onTestFinished }) => {
    const deferredLayout = input.startsWith("deferred");
    const sizes = new Map<Element, ResizeObserverCallback>();
    if (deferredLayout) {
      vi.stubGlobal(
        "ResizeObserver",
        class {
          constructor(private callback: ResizeObserverCallback) {}
          observe(row: Element) {
            sizes.set(row, this.callback);
          }
          unobserve(row: Element) {
            sizes.delete(row);
          }
          disconnect() {}
        },
      );
      onTestFinished(() => {
        vi.unstubAllGlobals();
      });
    }
    let end = 713;
    let top = 0;
    const original = Object.getOwnPropertyDescriptor(
      Element.prototype,
      "scrollTop",
    );
    if (!original) throw Error("Missing scrollTop descriptor");
    const size = (name: "scrollHeight" | "clientHeight", value: () => number) =>
      vi.spyOn(Element.prototype, name, "get").mockImplementation(function (
        this: Element,
      ) {
        return this.matches(".thread-feed") ? value() : 0;
      });
    const height = size("scrollHeight", () => end - 1 + 262);
    const client = size("clientHeight", () => 262);
    Object.defineProperty(Element.prototype, "scrollTop", {
      configurable: true,
      get() {
        return this.matches(".thread-feed") ? top : original.get?.call(this);
      },
      set(value) {
        if (this.matches(".thread-feed"))
          top = Math.max(0, Math.min(end, Math.trunc(value)));
        else original.set?.call(this, value);
      },
    });
    const bounds = Element.prototype.getBoundingClientRect;
    const geometry = vi
      .spyOn(Element.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: Element) {
        if (this.matches(".thread-feed")) return new DOMRect(0, 0, 390, 262);
        if (this.matches("[data-live-unread]"))
          return new DOMRect(0, end + 168 - top, 390, 24);
        if (
          this.matches("article") &&
          this.textContent?.includes("Saved reply 8")
        )
          return new DOMRect(0, 400 - top, 390, end + 168 - 400);
        if (this.matches("article") && this.textContent?.includes("New reply"))
          return new DOMRect(0, end + 192 - top, 390, 70);
        return bounds.call(this);
      });
    onTestFinished(() => {
      Object.defineProperty(Element.prototype, "scrollTop", original);
      height.mockRestore();
      client.mockRestore();
      geometry.mockRestore();
    });
    const { account, pane, pending } = await openSavedThread(
      "inbox",
      "covered",
      { checkingTail: true },
    );
    await waitFor(() => expect(account.readThreadPage).toHaveBeenCalled());
    const feed = pane.getByLabelText("Replies");
    expect(feed.scrollTop).toBe(713);
    if (deferredLayout) await act(async () => pending.resolve());
    const manual =
      input === "manual" ||
      input === "before scroll" ||
      input.endsWith("after input");
    if (manual) {
      feed.scrollTop = 670;
      if (input === "manual") fireEvent.scroll(feed);
    }
    const visibility = vi.spyOn(document, "visibilityState", "get");
    onTestFinished(() => visibility.mockRestore());
    if (input.startsWith("hidden")) {
      visibility.mockReturnValue("hidden");
      fireEvent(document, new Event("visibilitychange"));
    }
    end = 782;
    if (deferredLayout) {
      const row = pane.getByText("Saved reply 8").closest(".thread-reply");
      const resize = row && sizes.get(row);
      if (!resize) throw Error("Previous reply is not observed");
      act(() =>
        resize([{ target: row } as ResizeObserverEntry], {} as ResizeObserver),
      );
    } else await act(async () => pending.resolve());
    if (input.startsWith("hidden")) {
      visibility.mockReturnValue("visible");
      fireEvent(document, new Event("visibilitychange"));
    }
    expect(feed.scrollTop).toBe(manual ? 670 : 782);
  },
);
