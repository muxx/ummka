import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { expect, test, vi } from "vitest";
import * as scrollRange from "./timeline-scroll-range.ts";
import { observePageMarkers } from "./workspace-dom.test-utils.ts";
import {
  inboxItem,
  localRoot,
  page,
  reply,
} from "./workspace-thread.test-utils.ts";
import { liveWorkspace } from "./workspace-thread-actions.test-utils.tsx";
import {
  deferred,
  inboxRow,
  mount,
} from "./workspace-thread-mount.test-utils.tsx";

async function openSavedThread(
  inbox: boolean,
  gap = false,
  failure: "history" | "mark" = "history",
) {
  const account = mount(true, true, { writable: true });
  const root = inbox ? inboxRow(account) : localRoot();
  const saved = {
    ...reply,
    rootId: root.id,
    channelId: root.channelId,
    createAt: 202,
    updateAt: 202,
    messageSource: null,
  };
  account.readThreadWindow.mockResolvedValue({
    kind: "ready",
    root,
    replies: [saved],
    up: { kind: "end" },
    down: gap ? { kind: "remote", cursor: saved } : { kind: "end" },
  });
  if (failure === "mark")
    account.readFollowedThreadState.mockRejectedValueOnce(TypeError("network"));
  else account.readThreadPage.mockRejectedValueOnce(Error("network"));
  if (inbox)
    fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
  fireEvent.click(
    await screen.findByRole("button", {
      name: inbox ? /Review this build/ : /Open thread, 1 reply/,
    }),
  );
  const pane = await screen.findByRole("complementary", { name: "Thread" });
  const row = await within(pane).findByText(reply.message);
  return { account, pane, row };
}

async function savedThread(inbox: boolean) {
  const { account, pane, row } = await openSavedThread(inbox);
  const info = await waitFor(() => {
    const el = pane.querySelector<HTMLButtonElement>(".channel-refresh-info");
    if (!el) throw Error("Missing check result");
    return el;
  });
  expect(info.closest("header")).toBeTruthy();
  expect(pane.querySelector(".thread-feed")?.textContent).not.toContain(
    "Try again",
  );
  expect(account.readThreadPage).toHaveBeenCalledTimes(1);
  return { account, info, pane, row };
}

test.each([true, false])(
  "a saved thread keeps its reply through a second failure (inbox %s)",
  async (inbox) => {
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(390);
    const { account, info, pane, row } = await savedThread(inbox);
    fireEvent.click(info);
    const dialog = await screen.findByRole("dialog", {
      name: "Couldn’t check for new messages",
    });
    const retry = within(dialog).getByRole("button", { name: "Try again" });
    const request = deferred<typeof page>();
    account.readThreadPage.mockReturnValueOnce(request.promise);
    fireEvent.click(retry);
    fireEvent.click(retry);
    await waitFor(() =>
      expect(account.readThreadPage).toHaveBeenCalledTimes(2),
    );
    expect(retry.getAttribute("aria-disabled")).toBe("true");
    await act(async () => request.reject(Error("network")));
    expect(document.activeElement).toBe(retry);
    expect(within(pane).getByText(reply.message)).toBe(row);
    expect(account.readThreadPage).toHaveBeenCalledTimes(2);
  },
);

test("retrying a stored thread keeps draft focus and announces the signed result", async () => {
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(850);
  const { account, pane, row } = await savedThread(false);
  const draft = within(pane).getByRole<HTMLTextAreaElement>("textbox");
  fireEvent.change(draft, { target: { value: "Work in progress" } });
  const request = deferred<typeof page>();
  account.readThreadPage.mockReturnValueOnce(request.promise);
  fireEvent.click(within(pane).getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(account.readThreadPage).toHaveBeenCalledTimes(2));
  draft.focus();
  await act(async () => request.resolve(page));
  await within(pane).findByText("Messages updated");
  expect(document.activeElement).toBe(draft);
  expect(draft.value).toBe("Work in progress");
  expect(within(pane).getByText(reply.message)).toBe(row);
  expect(pane.querySelector(".channel-refresh-info")).toBeNull();
});

test("a late retry cannot announce success in a closed thread", async () => {
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(850);
  const { account, pane } = await savedThread(false);
  const request = deferred<typeof page>();
  account.readThreadPage.mockReturnValueOnce(request.promise);
  fireEvent.click(within(pane).getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(account.readThreadPage).toHaveBeenCalledTimes(2));
  fireEvent.click(within(pane).getByRole("button", { name: "Close thread" }));
  await act(async () => request.resolve(page));
  expect(screen.queryByText("Messages updated")).toBeNull();
  expect(screen.queryByRole("complementary", { name: "Thread" })).toBeNull();
});

test.each([
  [1, 420, 0],
  [1.25, 420, 0],
  [1, 895, 0],
  [1.25, 895, 0],
  [1.25, 900, 0],
  [1.25, 900, 0.8],
])(
  "a long channel name keeps the visible reply aligned through the fallback bar at zoom %s and scrollTop %s (rounding %s)",
  async (zoom, top, rounding) => {
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(320);
    vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(
      function (this: HTMLElement) {
        return this.matches(".thread-heading-context > button") ? 400 : 0;
      },
    );
    const { account, pane, row } = await savedThread(false);
    const bar = pane.querySelector<HTMLElement>("[data-reading-inset]");
    const feed = pane.querySelector<HTMLElement>(".thread-feed");
    const frame = feed?.parentElement;
    const article = row.closest("article");
    if (!bar || !feed || !frame || !article)
      throw Error("Missing thread or status");
    let inset = 0;
    Object.defineProperty(bar, "offsetHeight", { get: () => inset });
    // At 125% zoom one device pixel can disappear from the CSSOM range.
    const maximum = () => feed.scrollHeight - feed.clientHeight + rounding;
    vi.spyOn(scrollRange, "clampedTimelineOffset").mockImplementation(
      (_, offset) => Math.min(offset, maximum()),
    );
    let scrollTop = 0;
    Object.defineProperties(feed, {
      scrollTop: {
        get: () => Math.min(scrollTop, maximum()),
        set: (value: number) => {
          scrollTop = Math.max(0, Math.min(value, maximum()));
        },
      },
      clientHeight: { get: () => Number.parseFloat(feed.style.height) || 300 },
      scrollHeight: { value: 1200 },
      currentCSSZoom: { value: zoom },
    });
    Object.defineProperty(frame, "currentCSSZoom", { value: zoom });
    frame.getBoundingClientRect = () =>
      new DOMRect(0, inset * zoom, 320 * zoom, (300 - inset) * zoom);
    feed.getBoundingClientRect = () =>
      new DOMRect(0, inset * zoom, 320 * zoom, feed.clientHeight * zoom);
    article.getBoundingClientRect = () =>
      new DOMRect(
        0,
        (top + 140 + inset - feed.scrollTop) * zoom,
        320 * zoom,
        80 * zoom,
      );
    feed.scrollTop = top;
    fireEvent.scroll(feed);
    const request = deferred<typeof page>();
    account.readThreadPage.mockReturnValueOnce(request.promise);
    inset = 49;
    fireEvent.click(within(bar).getByRole("button", { name: "Try again" }));
    await waitFor(() =>
      expect(account.readThreadPage).toHaveBeenCalledTimes(2),
    );
    expect(article.getBoundingClientRect().top).toBe(140 * zoom);
    inset = 0;
    await act(async () => request.resolve(page));
    expect(article.getBoundingClientRect().top).toBe(140 * zoom);
    expect(document.activeElement).toBe(feed);
  },
);

test.each([false, true])(
  "a failed saved check only reports an unknown subscription on explicit request (gap %s)",
  async (gap) => {
    const { account, pane } = await openSavedThread(false, gap);
    const thread = within(pane);
    const check = await thread.findByRole("button", {
      name: "Check subscription",
    });
    expect(
      thread.queryByText("The subscription status is unknown."),
    ).toBeNull();
    const action = () =>
      pane.querySelector(
        gap ? ".thread-feed .page-edge__action" : ".channel-refresh-info",
      );
    expect(action()).toBeTruthy();
    expect(account.readThreadPage).toHaveBeenCalledTimes(1);
    account.readThreadPage.mockRejectedValueOnce(Error("offline"));
    fireEvent.click(check);
    await thread.findByText("The subscription status is unknown.");
    expect(account.readThreadPage.mock.calls[1][0].purpose).toBe(
      "subscription",
    );
    expect(action()).toBeTruthy();
  },
);

test.each([false, true])(
  "Threads resumes a visible local page when the opening check fails (page retry %s)",
  async (retryPage) => {
    const markers = observePageMarkers();
    const account = mount(true, true, { writable: true });
    const root = inboxRow(account);
    const rows = Array.from({ length: 126 }, (_, i) => ({
      ...reply,
      id: String(i + 1).padStart(26, "r"),
      rootId: root.id,
      channelId: root.channelId,
      createAt: 201 + i,
      updateAt: 201 + i,
      messageSource: null,
      message: `Saved reply ${i + 1}`,
    }));
    account.readFollowedThreads.mockResolvedValue({
      items: [
        {
          ...inboxItem(root),
          replyCount: rows.length,
          lastReplyAt: rows[125].createAt,
          lastViewedAt: rows[125].createAt,
          unreadReplies: 0,
        },
      ],
      nextBefore: null,
    });
    let failOnce = retryPage;
    account.readThreadWindow.mockImplementation(async ({ position }) => {
      const after = position.kind === "after";
      if (after && failOnce) {
        failOnce = false;
        throw new Error("storage");
      }
      return {
        kind: "ready",
        root,
        replies: after ? rows.slice(120) : rows.slice(0, 120),
        up: { kind: "end" },
        down: after ? { kind: "end" } : { kind: "local", cursor: rows[119] },
      };
    });
    const check = deferred<typeof page>();
    account.readThreadPage.mockReturnValueOnce(check.promise);
    fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
    fireEvent.click(
      await screen.findByRole("button", { name: /Review this build/ }),
    );
    const pane = await screen.findByRole("complementary", { name: "Thread" });
    await within(pane).findByText(rows[119].message);
    await waitFor(() =>
      expect(account.readThreadPage).toHaveBeenCalledTimes(1),
    );
    const edge = pane.querySelector('[data-thread-edge="down"]');
    const enter = edge && markers.get(edge);
    if (!edge || !enter) throw Error("Missing local edge");
    await act(async () => enter());
    expect(within(pane).queryByText(rows[125].message)).toBeNull();
    await act(async () => check.reject(Error("network")));
    // A stationary edge only gets another initial report from a new observer.
    const resume = markers.get(edge);
    if (resume && resume !== enter) await act(async () => resume());
    if (retryPage) {
      const feed = within(pane).getByLabelText("Replies");
      const retry = await within(feed).findByRole("button", {
        name: /Try again$/,
      });
      expect(pane.querySelector(".channel-refresh-info")).toBeTruthy();
      fireEvent.click(retry);
    }
    expect(await within(pane).findByText(rows[125].message)).toBeTruthy();
    expect(pane.querySelector(".channel-refresh-info")).toBeTruthy();
    expect(account.readThreadPage).toHaveBeenCalledTimes(1);
    expect(account.markFollowedThreadRead).not.toHaveBeenCalled();
  },
);

test.each(["success", "mark failure", "history failure", "gap", "closed"])(
  "a saved thread keeps a single retry across the mark and history requests (%s)",
  async (outcome) => {
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(850);
    const { account, pane, row } = await openSavedThread(
      false,
      outcome === "gap",
      "mark",
    );
    const thread = within(pane);
    const feed = thread.getByLabelText("Replies");
    const retry = await thread.findByRole("button", { name: "Try again" });
    expect(feed.contains(retry)).toBe(false);
    expect(account.readThreadPage).not.toHaveBeenCalled();
    const mark =
      deferred<Awaited<ReturnType<typeof account.readFollowedThreadState>>>();
    const history = deferred<typeof page>();
    account.readFollowedThreadState.mockReturnValueOnce(mark.promise);
    account.readThreadPage.mockReturnValueOnce(history.promise);
    fireEvent.click(retry);
    fireEvent.click(retry);
    await waitFor(() =>
      expect(account.readFollowedThreadState).toHaveBeenCalledTimes(2),
    );
    expect(retry.getAttribute("aria-disabled")).toBe("true");
    expect(account.readThreadPage).not.toHaveBeenCalled();
    if (outcome === "closed") {
      fireEvent.click(thread.getByRole("button", { name: "Close thread" }));
      await act(async () => mark.reject(TypeError("network")));
      expect(screen.queryByText("Messages updated")).toBeNull();
      expect(
        screen.queryByRole("complementary", { name: "Thread" }),
      ).toBeNull();
      expect(account.readThreadPage).not.toHaveBeenCalled();
      expect(account.markFollowedThreadRead).not.toHaveBeenCalled();
      return;
    }
    if (outcome === "mark failure") {
      await act(async () => mark.reject(TypeError("network")));
      expect(account.readThreadPage).not.toHaveBeenCalled();
    } else {
      await act(async () =>
        mark.resolve({
          id: localRoot().id,
          lastViewedAt: 202,
          unreadReplies: 0,
          unreadMentions: 0,
          following: true,
        }),
      );
      await waitFor(() =>
        expect(account.readThreadPage).toHaveBeenCalledTimes(1),
      );
      expect(retry.getAttribute("aria-disabled")).toBe("true");
      expect(thread.queryByText("Messages updated")).toBeNull();
      if (outcome === "success") {
        await act(async () => history.resolve(page));
        await thread.findByText("Messages updated");
        expect(document.activeElement).toBe(feed);
        expect(thread.getByText(reply.message)).toBe(row);
        return;
      }
      await act(async () => history.reject(TypeError("network")));
    }
    expect(thread.queryByText("Messages updated")).toBeNull();
    expect(account.markFollowedThreadRead).not.toHaveBeenCalled();
    expect(thread.getByText(reply.message)).toBe(row);
    if (outcome === "gap") {
      expect(pane.querySelector(".channel-refresh-info")).toBeNull();
      expect(
        within(feed).getByRole("button", { name: /Try again$/ }),
      ).toBeTruthy();
    } else {
      expect(thread.getByRole("button", { name: "Try again" })).toBe(retry);
      expect(document.activeElement).toBe(retry);
      expect(retry.hasAttribute("aria-disabled")).toBe(false);
    }
  },
);

test("an earlier local page error cannot end a pending opening retry", async () => {
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(850);
  const markers = observePageMarkers();
  const account = mount(true, true, { writable: true });
  const root = localRoot();
  const rows = Array.from({ length: 120 }, (_, i) => ({
    ...reply,
    id: String(i + 1).padStart(26, "r"),
    rootId: root.id,
    channelId: root.channelId,
    createAt: 201 + i,
    updateAt: 201 + i,
    messageSource: null,
    message: "Saved reply " + i,
  }));
  account.readThreadWindow.mockImplementation(async ({ position }) => {
    if (position.kind === "before") throw new Error("storage");
    return {
      kind: "ready",
      root,
      replies: rows,
      up: { kind: "local", cursor: rows[0] },
      down: { kind: "end" },
    };
  });
  const mark =
    deferred<Awaited<ReturnType<typeof account.readFollowedThreadState>>>();
  account.readFollowedThreadState
    .mockRejectedValueOnce(TypeError("network"))
    .mockReturnValueOnce(mark.promise);
  fireEvent.click(
    await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
  );
  const pane = await screen.findByRole("complementary", { name: "Thread" });
  const retry = await within(pane).findByRole("button", { name: "Try again" });
  const feed = within(pane).getByLabelText("Replies");
  const edge = pane.querySelector('[data-thread-edge="up"]');
  const enter = edge && markers.get(edge);
  if (!enter) throw Error("Expected earlier local page");
  await act(async () => enter());
  const localRetry = await within(feed).findByRole("button", {
    name: /Try again$/,
  });
  fireEvent.click(retry);
  await waitFor(() =>
    expect(account.readFollowedThreadState).toHaveBeenCalledTimes(2),
  );
  expect(retry.getAttribute("aria-disabled")).toBe("true");
  expect(localRetry.isConnected).toBe(true);
  expect(document.activeElement).toBe(retry);
  await act(async () => mark.reject(TypeError("network")));
  expect(document.activeElement).toBe(retry);
  expect(retry.getAttribute("aria-disabled")).toBeNull();
  expect(account.readThreadPage).not.toHaveBeenCalled();
});

test.each([true, false])(
  "a saved Threads selection retries destination confirmation in place (mark failed %s)",
  async (failMark) => {
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(850);
    const { account, teamRead } = liveWorkspace();
    const root = inboxRow(account);
    const saved = {
      ...reply,
      rootId: root.id,
      channelId: root.channelId,
      createAt: 202,
      updateAt: 202,
      messageSource: null,
    };
    account.readThreadWindow.mockResolvedValue({
      kind: "ready",
      root,
      replies: [saved],
      up: { kind: "end" },
      down: { kind: "end" },
    });
    const mark = {
      id: root.id,
      lastViewedAt: 202,
      unreadReplies: 0,
      unreadMentions: 0,
      following: true as const,
    };
    if (failMark)
      account.readFollowedThreadState.mockRejectedValueOnce(
        TypeError("network"),
      );
    account.readFollowedThreadState.mockResolvedValue(mark);
    account.readPostDestination
      .mockRejectedValueOnce(TypeError("network"))
      .mockRejectedValueOnce(TypeError("network"));
    const pane = await openStaleSelection(account, teamRead);
    const row = await within(pane).findByText(reply.message);
    const retry = await within(pane).findByRole("button", {
      name: "Try again",
    });
    expect(account.readFollowedThreadState).toHaveBeenCalledTimes(1);
    expect(account.readPostDestination).toHaveBeenCalledTimes(1);
    const pendingMark = deferred<typeof mark>();
    if (failMark)
      account.readFollowedThreadState.mockReturnValueOnce(pendingMark.promise);
    fireEvent.click(retry);
    await waitFor(() =>
      expect(account.readPostDestination).toHaveBeenCalledTimes(2),
    );
    if (failMark) {
      expect(retry.getAttribute("aria-disabled")).toBe("true");
      await act(async () => pendingMark.resolve(mark));
    }
    await waitFor(() => expect(retry.getAttribute("aria-disabled")).toBeNull());
    expect(document.activeElement).toBe(retry);
    expect(account.readThreadPage).not.toHaveBeenCalled();
    expect(account.markFollowedThreadRead).not.toHaveBeenCalled();
    const history = deferred<typeof page>();
    account.readThreadPage.mockReturnValueOnce(history.promise);
    fireEvent.click(retry);
    await waitFor(() =>
      expect(account.readThreadPage).toHaveBeenCalledTimes(1),
    );
    expect(retry.getAttribute("aria-disabled")).toBe("true");
    expect(account.readFollowedThreadState).toHaveBeenCalledTimes(
      failMark ? 2 : 1,
    );
    expect(account.readPostDestination).toHaveBeenCalledTimes(3);
    expect(within(pane).getByText(reply.message)).toBe(row);
    await act(async () =>
      history.resolve({
        ...page,
        root: { ...root, rootId: "" },
        replies: [saved],
      }),
    );
    await within(pane).findByText("Messages updated");
  },
);

async function openStaleSelection(
  account: ReturnType<typeof liveWorkspace>["account"],
  teamRead: () => Promise<void>,
) {
  const threads = () => screen.getByRole("button", { name: /^Threads/ });
  const entry = () =>
    screen.findByRole("button", { name: /Review this build/ });
  fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
  await entry();
  fireEvent.click(screen.getByRole("button", { name: "General" }));
  account.readFollowedThreads.mockReturnValue(
    deferred<Awaited<ReturnType<typeof account.readFollowedThreads>>>().promise,
  );
  await teamRead();
  fireEvent.click(threads());
  fireEvent.click(await entry());
  return screen.findByRole("complementary", { name: "Thread" });
}

test.each(["ready", "error", "closed", "offline", "reconnected"])(
  "a mark retry waits for the signed page when SQLite owns the newer edge (%s)",
  async (outcome) => {
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(850);
    const markers = observePageMarkers();
    const { account, teamRead } = liveWorkspace();
    const root = inboxRow(account);
    const rows = Array.from({ length: 126 }, (_, i) => ({
      ...reply,
      id: String(i + 1).padStart(26, "r"),
      rootId: root.id,
      channelId: root.channelId,
      createAt: 201 + i,
      updateAt: 201 + i,
      messageSource: null,
      message: "Saved reply " + i,
    }));
    let continuation = deferred<void>();
    account.readThreadWindow.mockImplementation(async ({ position }) => {
      const newer = position.kind === "after";
      if (newer) await continuation.promise;
      return {
        kind: "ready",
        root,
        replies: newer ? rows.slice(120) : rows.slice(0, 120),
        up: { kind: "end" },
        down: newer ? { kind: "end" } : { kind: "local", cursor: rows[119] },
      };
    });
    account.readFollowedThreadState
      .mockRejectedValueOnce(TypeError("network"))
      .mockResolvedValue({
        id: root.id,
        lastViewedAt: 325,
        unreadReplies: 0,
        unreadMentions: 0,
        following: true,
      });
    const history = deferred<typeof page>();
    account.readThreadPage.mockReturnValueOnce(history.promise);
    const pane = await openStaleSelection(account, teamRead);
    const thread = within(pane);
    const retry = await thread.findByRole("button", { name: "Try again" });
    const edge = pane.querySelector('[data-thread-edge="down"]');
    const enter = edge && markers.get(edge);
    if (!enter) throw Error("Expected newer local edge");
    await act(async () => enter());
    expect(
      account.readThreadWindow.mock.calls.some(
        ([request]) => request.position.kind === "after",
      ),
    ).toBe(true);
    fireEvent.click(retry);
    await waitFor(() =>
      expect(account.readFollowedThreadState).toHaveBeenCalledTimes(2),
    );
    expect(retry.getAttribute("aria-disabled")).toBe("true");
    expect(account.readThreadPage).not.toHaveBeenCalled();
    if (outcome === "closed")
      fireEvent.click(thread.getByRole("button", { name: "Close thread" }));
    if (outcome === "offline" || outcome === "reconnected")
      await act(async () => account.setOnline(false));
    if (outcome === "reconnected")
      await act(async () => account.setOnline(true));
    await act(async () =>
      outcome === "error"
        ? continuation.reject(Error("storage"))
        : continuation.resolve(),
    );
    if (outcome === "closed") {
      expect(account.readThreadPage).not.toHaveBeenCalled();
      return;
    }
    if (outcome === "offline") {
      await thread.findByText("Saved reply 125");
      expect(account.readThreadPage).not.toHaveBeenCalled();
      await act(async () => account.setOnline(true));
    }
    await waitFor(() =>
      expect(account.readThreadPage).toHaveBeenCalledTimes(1),
    );
    if (outcome === "offline" || outcome === "reconnected") {
      expect(account.readThreadPage.mock.calls[0][0]).toMatchObject({
        direction: "down",
        cursor: { id: rows[124].id },
      });
      await act(async () =>
        history.resolve({
          ...page,
          root: { ...root, rootId: "" },
          replies: [rows[125]],
        }),
      );
      expect(account.readThreadPage).toHaveBeenCalledTimes(1);
      expect(account.markFollowedThreadRead).not.toHaveBeenCalled();
      return;
    }
    expect(retry.getAttribute("aria-disabled")).toBe("true");
    expect(thread.queryByText("Messages updated")).toBeNull();
    if (outcome === "error") {
      const feed = thread.getByLabelText("Replies");
      const local = within(feed).getByRole("button", { name: /Try again$/ });
      expect(local.getAttribute("aria-disabled")).toBe("true");
      const reads = account.readThreadWindow.mock.calls.length;
      local.focus();
      fireEvent.click(local);
      expect(document.activeElement).toBe(local);
      expect(account.readThreadWindow).toHaveBeenCalledTimes(reads);
      await act(async () => history.reject(TypeError("network")));
      expect(document.activeElement).toBe(local);
      expect(local.hasAttribute("aria-disabled")).toBe(false);
      continuation = deferred<void>();
      const boundary = local.closest("[data-thread-edge]");
      local.focus();
      fireEvent.click(local);
      expect(document.activeElement).toBe(boundary);
      await act(async () => continuation.reject(Error("storage")));
      const again = within(feed).getByRole("button", { name: /Try again$/ });
      expect(document.activeElement).toBe(again);
      expect(thread.queryByText("Messages updated")).toBeNull();
      expect(account.readThreadPage).toHaveBeenCalledTimes(1);
      expect(retry.isConnected).toBe(true);
      const next = deferred<typeof page>();
      account.readThreadPage.mockReturnValueOnce(next.promise);
      fireEvent.click(retry);
      await waitFor(() =>
        expect(account.readThreadPage).toHaveBeenCalledTimes(2),
      );
      expect(retry.getAttribute("aria-disabled")).toBe("true");
      expect(again.getAttribute("aria-disabled")).toBe("true");
      await act(async () =>
        next.resolve({
          ...page,
          root: { ...root, rootId: "" },
          replies: rows.slice(120),
        }),
      );
      await thread.findByText("Messages updated");
      expect(again.isConnected).toBe(false);
    } else {
      expect(account.readThreadPage.mock.calls[0][0]).toMatchObject({
        direction: "down",
        cursor: { id: rows[124].id },
      });
      await act(async () =>
        history.resolve({
          ...page,
          root: { ...root, rootId: "" },
          replies: [rows[125]],
        }),
      );
      await thread.findByText("Messages updated");
    }
  },
);

test.each(["up", "down", "neither"] as const)(
  "a mark retry checks both signed pages at an earlier unread boundary (%s failed)",
  async (failed) => {
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(850);
    const { account, teamRead } = liveWorkspace();
    const root = inboxRow(account);
    const saved = {
      ...reply,
      rootId: root.id,
      channelId: root.channelId,
      createAt: 250,
      updateAt: 250,
      messageSource: null,
    };
    account.readThreadWindow.mockResolvedValue({
      kind: "ready",
      root,
      replies: [saved],
      up: { kind: "remote", cursor: saved },
      down: { kind: "end" },
    });
    account.readFollowedThreadState
      .mockRejectedValueOnce(TypeError("offline"))
      .mockResolvedValue({
        id: root.id,
        lastViewedAt: 200,
        unreadReplies: 1,
        unreadMentions: 0,
        following: true,
      });
    account.readThreadPage.mockImplementation(async ({ direction }) => {
      if (direction === failed) throw TypeError("offline");
      return {
        ...page,
        root: { ...root, rootId: "", messageSource: undefined },
        replies:
          direction === "up" ? [] : [{ ...saved, messageSource: undefined }],
      };
    });
    const pane = await openStaleSelection(account, teamRead);
    const thread = within(pane);
    fireEvent.click(await thread.findByRole("button", { name: "Try again" }));
    if (failed === "neither") {
      await thread.findByText("Messages updated");
      expect(account.readThreadPage).toHaveBeenCalledTimes(2);
      return;
    }
    const feed = within(thread.getByLabelText("Replies"));
    await feed.findByRole("button", { name: /Try again$/ });
    expect(
      account.readThreadPage.mock.calls.map(([q]) => q.direction).sort(),
    ).toEqual(["down", "up"]);
    expect(thread.queryByText("Messages updated")).toBeNull();
    expect(account.markFollowedThreadRead).not.toHaveBeenCalled();
  },
);
