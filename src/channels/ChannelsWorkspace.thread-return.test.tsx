import { deferred, inboxRow } from "./workspace-thread-mount.test-utils.tsx";

// Install the native mocks before importing Tauri.

import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { ResponseError } from "../../vendor/mattermost/index.js";
import * as threadInbox from "./thread-inbox.ts";
import {
  design,
  foreign,
  inboxItem,
  page,
  reply,
} from "./workspace-thread.test-utils.ts";
import { liveWorkspace } from "./workspace-thread-actions.test-utils.tsx";

const threads = () => screen.findByRole("button", { name: /^Threads/ });
const pane = async () =>
  within(await screen.findByRole("complementary", { name: "Thread" }));

async function openInbox(mentions = 0, unread = 0, queuedRecovery = false) {
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(
    function (this: HTMLElement) {
      return this.matches(".thread-feed") ? 300 : 0;
    },
  );
  const { account, teamRead } = liveWorkspace(true, false, undefined, {
    queuedRecovery,
  });
  const post = inboxRow(account);
  const first = {
    ...reply,
    channelId: design,
    rootId: post.id,
    userId: foreign,
    message: "Earlier",
    createAt: 202,
    updateAt: 202,
  };
  const last = {
    ...first,
    id: "p".repeat(26),
    createAt: 301,
    updateAt: 301,
    message: "Just in",
  };
  const mark = {
    id: post.id,
    unreadReplies: unread,
    unreadMentions: mentions,
    lastViewedAt: 202 - unread,
    lastReplyAt: 202,
  };
  account.readFollowedThreads.mockImplementation(async () => ({
    items: [{ ...inboxItem(post), ...mark }],
    nextBefore: null,
  }));
  account.readFollowedThreadState.mockImplementation(async () => ({
    ...mark,
    following: true,
  }));
  const newReplies = [last];
  account.readThreadPage.mockImplementation(async () => ({
    ...page,
    root: { ...post, rootId: "", messageSource: undefined, isFollowing: true },
    replies: mark.lastReplyAt === 202 ? [first] : [first, ...newReplies],
  }));
  const write = account.markFollowedThreadRead;
  write.mockImplementation(async (_team, _root, at, _signal, sent) => {
    sent?.();
    mark.lastViewedAt = at ?? Date.now();
    mark.unreadReplies = 0;
    mark.unreadMentions = 0;
    return { ...mark };
  });
  fireEvent.click(await threads());
  const row = await screen.findByRole("button", { name: /Review this build/ });
  return { account, focus, teamRead, mark, write, row, post, newReplies };
}

test.each(["before", "after"])(
  "the unread list refresh arrives %s reopening the active thread",
  async (order) => {
    const { row, teamRead, mark, write } = await openInbox();
    fireEvent.click(row);
    await (await pane()).findByText("Earlier");
    fireEvent.click(screen.getByRole("button", { name: "General" }));
    await screen.findByRole("main", { name: "General" });
    mark.lastReplyAt = 301;
    mark.unreadReplies = 1;
    if (order === "before") await teamRead();
    expect(write).not.toHaveBeenCalled();
    fireEvent.click(await threads());
    await (await pane()).findByText("Just in");
    if (order === "after") await teamRead();
    await waitFor(() => expect(write).toHaveBeenCalledOnce());
    expect(mark.lastViewedAt).toBeGreaterThanOrEqual(301);
    const selected = await screen.findByRole("button", {
      name: /Review this build/,
    });
    expect(selected.getAttribute("aria-current")).toBe("true");
    await waitFor(() =>
      expect(selected.hasAttribute("data-unread")).toBe(false),
    );
  },
);

test("a manual unread boundary on the same reply survives a list refresh", async () => {
  const { row, teamRead, mark, write } = await openInbox();
  fireEvent.click(row);
  await (await pane()).findByText("Earlier");
  mark.lastViewedAt = 201;
  mark.unreadReplies = 1;
  await teamRead();
  await waitFor(() => expect(row.hasAttribute("data-unread")).toBe(true));
  expect(write).not.toHaveBeenCalled();
});

test("a mention at the last viewed millisecond clears only on a focused visit", async () => {
  const { row, focus, write, mark } = await openInbox(1);
  focus.mockReturnValue(false);
  fireEvent.click(row);
  const thread = await pane();
  await thread.findByText("Earlier");
  expect(row.querySelector(".inbox-mention-count")?.textContent).toBe("1");
  expect(
    thread.queryByRole("separator", { name: "Unread replies" }),
  ).toBeNull();
  expect(write).not.toHaveBeenCalled();
  focus.mockReturnValue(true);
  fireEvent.focus(window);
  await waitFor(() => expect(write).toHaveBeenCalledOnce());
  expect(mark.lastViewedAt).toBeGreaterThan(202);
  await waitFor(() =>
    expect(row.querySelector(".inbox-mention-count")).toBeNull(),
  );
  fireEvent.focus(window);
  expect(write).toHaveBeenCalledOnce();
});

test("a mention outside the visible end waits for the reader to scroll", async () => {
  const { row, write, focus } = await openInbox(1);
  focus.mockReturnValue(false);
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(
    function (this: HTMLElement) {
      return this.matches(".thread-feed") ? 700 : 0;
    },
  );
  fireEvent.click(row);
  const feed = (
    await (await pane()).findByText("Earlier")
  ).closest<HTMLElement>(".thread-feed");
  if (!feed) throw Error("Missing thread feed");
  feed.scrollTop = 200;
  fireEvent.scroll(feed);
  focus.mockReturnValue(true);
  await act(async () => {
    fireEvent.focus(window);
  });
  expect(write).not.toHaveBeenCalled();
  feed.scrollTop = 400;
  fireEvent.scroll(feed);
  await waitFor(() => expect(write).toHaveBeenCalledOnce());
});

async function markRowRead(row: HTMLElement) {
  const item = row.closest("li");
  if (!item) throw Error("Missing inbox row");
  fireEvent.click(
    within(item).getByRole("button", { name: "Discussion actions" }),
  );
  const menu = within(
    await screen.findByRole("dialog", { name: "Discussion actions" }),
  );
  fireEvent.click(menu.getByRole("button", { name: "Mark as read" }));
}

test.each([true, false])(
  "a manual end mention read uses the signed time and checks the result (cleared: %s)",
  async (cleared) => {
    const { row, write, mark } = await openInbox(1);
    write.mockImplementationOnce(async (_team, _root, at, _signal, sent) => {
      sent?.();
      mark.lastViewedAt = at ?? 142;
      mark.unreadReplies = Number(mark.lastViewedAt < 202);
      mark.unreadMentions = Number(!cleared || mark.lastViewedAt <= 202);
      return { ...mark };
    });
    await markRowRead(row);
    await waitFor(() => expect(write).toHaveBeenCalledOnce());
    expect(write.mock.calls[0]?.[2]).toBe(203);
    if (!cleared) {
      await screen.findByText("Couldn’t update the read status.");
      expect(screen.queryByText("Marked as read.")).toBeNull();
      return;
    }
    await waitFor(() =>
      expect(row.querySelector(".inbox-mention-count")).toBeNull(),
    );
  },
);

test("a newer mention beyond the loaded end cannot confirm the current window", async () => {
  const { row, mark, teamRead, write } = await openInbox();
  fireEvent.click(row);
  await (await pane()).findByText("Earlier");
  mark.lastReplyAt = 301;
  mark.lastViewedAt = 301;
  mark.unreadMentions = 1;
  await teamRead();
  await waitFor(() =>
    expect(row.querySelector(".inbox-mention-count")?.textContent).toBe("1"),
  );
  expect(write).not.toHaveBeenCalled();
});

test("a manual unread sent with the new last reply wins over reopening", async () => {
  const { row, teamRead, mark, write, focus } = await openInbox();
  fireEvent.click(row);
  await (await pane()).findByText("Earlier");
  fireEvent.click(screen.getByRole("button", { name: "General" }));
  await screen.findByRole("main", { name: "General" });
  focus.mockReturnValue(false);
  mark.lastReplyAt = 301;
  fireEvent.click(await threads());
  await (await pane()).findByText("Just in");
  mark.lastViewedAt = 300;
  mark.unreadReplies = 1;
  await teamRead();
  focus.mockReturnValue(true);
  await act(async () => {
    fireEvent.focus(window);
  });
  expect(write).not.toHaveBeenCalled();
});

test("a refreshed end mention supersedes the opening unread count", async () => {
  const { row, teamRead, mark, write, focus } = await openInbox(1, 1);
  focus.mockReturnValue(false);
  fireEvent.click(row);
  await (await pane()).findByText("Earlier");
  mark.lastViewedAt = 202;
  mark.unreadReplies = 0;
  await teamRead();
  expect(write).not.toHaveBeenCalled();
  focus.mockReturnValue(true);
  fireEvent.focus(window);
  await waitFor(() => expect(write).toHaveBeenCalledOnce());
  expect(mark.lastViewedAt).toBeGreaterThan(202);
});

test.each([true, false])(
  "a lost end mention receipt is checked before retry (applied: %s)",
  async (applied) => {
    const { row, mark, write } = await openInbox(1);
    write.mockImplementationOnce(async (_team, _root, at, _signal, sent) => {
      sent?.();
      if (applied) {
        mark.lastViewedAt = at ?? Date.now();
        mark.unreadMentions = 0;
      }
      throw new TypeError("Lost receipt");
    });
    fireEvent.click(row);
    await (await pane()).findByText("Earlier");
    fireEvent.focus(window);
    await waitFor(() =>
      expect(row.querySelector(".inbox-mention-count")).toBeNull(),
    );
    await waitFor(() => expect(write).toHaveBeenCalledTimes(applied ? 1 : 2));
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Check read status" }),
      ).toBeNull(),
    );
    expect(mark.lastViewedAt).toBeGreaterThan(202);
    if (!applied) expect(write.mock.calls[1]?.[2]).toBe(203);
  },
);

test("the first mention receipt leaves a reply arriving on the server unread", async () => {
  const { mark, write, row } = await openInbox(1);
  write.mockImplementationOnce(async (_team, _root, at, _signal, sent) => {
    sent?.();
    mark.lastReplyAt = 301;
    mark.lastViewedAt = at ?? Date.now();
    mark.unreadReplies = Number(mark.lastReplyAt > mark.lastViewedAt);
    mark.unreadMentions = Number(202 >= mark.lastViewedAt);
    return { ...mark };
  });
  fireEvent.click(row);
  await (await pane()).findByText("Earlier");
  await waitFor(() => expect(write).toHaveBeenCalledOnce());
  expect(mark.lastViewedAt).toBe(203);
  expect(mark.unreadReplies).toBe(1);
  expect(mark.unreadMentions).toBe(0);
});

async function reopenBeforeList(withEarlierReply = false) {
  const view = await openInbox();
  const { row, mark, newReplies } = view;
  if (withEarlierReply)
    newReplies.unshift({
      ...newReplies[0],
      id: "q".repeat(26),
      createAt: 299,
      updateAt: 299,
      message: "Before the last reply",
    });
  fireEvent.click(row);
  await (await pane()).findByText("Earlier");
  fireEvent.click(screen.getByRole("button", { name: "General" }));
  await screen.findByRole("main", { name: "General" });
  mark.lastReplyAt = 301;
  fireEvent.click(await threads());
  await (await pane()).findByText("Just in");
  return view;
}

test("a late reply receipt preserves a reply one millisecond beyond the end", async () => {
  const { mark, write, teamRead } = await reopenBeforeList();
  write.mockImplementationOnce(async (_team, _root, at, _signal, sent) => {
    sent?.();
    mark.lastReplyAt = 302;
    mark.lastViewedAt = at ?? Date.now();
    mark.unreadReplies = Number(mark.lastReplyAt > mark.lastViewedAt);
    return { ...mark };
  });
  mark.unreadReplies = 1;
  await teamRead();
  await waitFor(() => expect(write).toHaveBeenCalledOnce());
  expect(mark.lastViewedAt).toBe(301);
  expect(mark.unreadReplies).toBe(1);
});

test.each(["before", "after"])(
  "a reply becoming an end mention %s dispatch starts a fresh receipt",
  async (phase) => {
    const { teamRead, mark, write } = await reopenBeforeList();
    const release = deferred<void>();
    const sentOld = vi.fn();
    write.mockImplementationOnce(async (_team, _root, _at, _signal, sent) => {
      if (phase === "before") await release.promise;
      sent?.();
      sentOld();
      if (phase === "after") await release.promise;
      throw new TypeError("Lost receipt");
    });
    mark.unreadReplies = 1;
    await teamRead();
    await waitFor(() => expect(write).toHaveBeenCalledOnce());
    mark.lastViewedAt = 301;
    mark.unreadReplies = 0;
    mark.unreadMentions = 1;
    await teamRead();
    await act(async () => release.resolve());
    expect(sentOld).toHaveBeenCalledTimes(phase === "before" ? 0 : 1);
    fireEvent.focus(window);
    await waitFor(() => expect(write).toHaveBeenCalledTimes(2));
    expect(mark.lastViewedAt).toBe(302);
    expect(mark.unreadMentions).toBe(0);
  },
);

test("a late end mention remains bounded after focus returns above it", async () => {
  const { mark, write, row, focus, teamRead } = await openInbox(1, 1);
  focus.mockReturnValue(false);
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(
    function (this: HTMLElement) {
      return this.matches(".thread-feed") ? 700 : 0;
    },
  );
  fireEvent.click(row);
  const feed = (
    await (await pane()).findByText("Earlier")
  ).closest<HTMLElement>(".thread-feed");
  if (!feed) throw Error("Missing feed");
  feed.scrollTop = 100;
  fireEvent.scroll(feed);
  mark.lastViewedAt = 202;
  mark.unreadReplies = 0;
  await teamRead();
  write.mockImplementationOnce(async (_team, _root, at, _signal, sent) => {
    sent?.();
    mark.lastReplyAt = 301;
    mark.lastViewedAt = at ?? Date.now();
    mark.unreadReplies = Number(mark.lastReplyAt > mark.lastViewedAt);
    mark.unreadMentions = Number(202 >= mark.lastViewedAt);
    return { ...mark };
  });
  focus.mockReturnValue(true);
  await act(async () => {
    fireEvent.focus(window);
  });
  expect(write).not.toHaveBeenCalled();
  feed.scrollTop = 400;
  fireEvent.scroll(feed);
  await waitFor(() => expect(write).toHaveBeenCalledOnce());
  expect(mark.lastViewedAt).toBe(203);
  expect(mark.unreadReplies).toBe(1);
});

test.each([299, 301])(
  "a late list with a mention at %i confirms only the verified boundary",
  async (mentionAt) => {
    const { mark, write, teamRead } = await reopenBeforeList(true);
    mark.unreadReplies = 2;
    mark.unreadMentions = 1;
    write.mockImplementationOnce(async (_team, _root, at, _signal, sent) => {
      sent?.();
      if (mentionAt === 299) mark.lastReplyAt = 302;
      mark.lastViewedAt = at ?? Date.now();
      mark.unreadReplies = Number(mark.lastReplyAt > mark.lastViewedAt);
      mark.unreadMentions = Number(mentionAt >= mark.lastViewedAt);
      return { ...mark };
    });
    await teamRead();
    await waitFor(() =>
      expect(write).toHaveBeenCalledTimes(mentionAt === 299 ? 1 : 2),
    );
    expect(write.mock.calls[0]?.[2]).toBe(301);
    expect(mark.unreadMentions).toBe(0);
    if (mentionAt === 299) expect(mark.unreadReplies).toBe(1);
    else expect(write.mock.calls[1]?.[2]).toBe(302);
  },
);

test.each([
  "scroll",
  "coalesced scroll",
  "refresh",
  "later total",
  "focus loss",
])("dispatch rechecks the visible end after a %s", async (change) => {
  const opened = vi.spyOn(threadInbox, "openThreadInbox");
  const { account, post, row, mark, write, focus } = await openInbox(1);
  const release = deferred<void>();
  const sentOld = vi.fn();
  write.mockImplementationOnce(async (_team, _root, _at, _signal, sent) => {
    await release.promise;
    sent?.();
    sentOld();
    return { ...mark };
  });
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(
    function (this: HTMLElement) {
      return this.matches(".thread-feed") ? 700 : 0;
    },
  );
  fireEvent.click(row);
  const feed = (
    await (await pane()).findByText("Earlier")
  ).closest<HTMLElement>(".thread-feed");
  if (!feed) throw Error("Missing feed");
  await waitFor(() => expect(write).toHaveBeenCalledOnce());
  const inbox = opened.mock.results.at(-1)?.value;
  if (!inbox) throw Error("Missing inbox");
  const list = () => ({
    items: [{ ...inboxItem(post), ...mark }],
    nextBefore: null,
  });
  const held = deferred<ReturnType<typeof list>>();
  if (change === "scroll" || change === "coalesced scroll")
    feed.scrollTop = 100;
  else if (change === "focus loss") focus.mockReturnValue(false);
  else if (change === "later total") {
    await act(async () => inbox.refreshTotals());
  } else {
    account.readFollowedThreads.mockReturnValueOnce(held.promise);
    await act(async () => {
      void inbox.refreshReadState();
    });
    await waitFor(() =>
      expect(account.readFollowedThreads).toHaveBeenCalledTimes(2),
    );
  }
  await act(async () => release.resolve());
  expect(sentOld).not.toHaveBeenCalled();
  if (change === "scroll" || change === "coalesced scroll") {
    if (change === "scroll") fireEvent.scroll(feed);
    feed.scrollTop = 400;
    fireEvent.scroll(feed);
  } else if (change === "focus loss") {
    focus.mockReturnValue(true);
    fireEvent.focus(window);
  } else if (change === "refresh") await act(async () => held.resolve(list()));
  await waitFor(() => expect(write).toHaveBeenCalledTimes(2));
  expect(mark.lastViewedAt).toBe(203);
});

test.each(["reply", "mention"])(
  "refreshing an unchanged %s after a refusal waits for an explicit retry",
  async (kind) => {
    const { row, account, write, mark, teamRead } =
      kind === "reply" ? await reopenBeforeList() : await openInbox(1);
    const initialReads = account.readFollowedThreads.mock.calls.length;
    write.mockImplementationOnce(async (_team, _root, _at, _signal, sent) => {
      sent?.();
      throw new ResponseError(new Response(null, { status: 400 }));
    });
    if (kind === "reply") {
      mark.unreadReplies = 1;
      await teamRead();
    } else fireEvent.click(row);
    const thread = await pane();
    await waitFor(() =>
      expect(account.readFollowedThreads).toHaveBeenCalledTimes(
        initialReads + (kind === "reply" ? 2 : 1),
      ),
    );
    await act(async () => {
      fireEvent.focus(window);
    });
    expect(write).toHaveBeenCalledOnce();
    const retry = await thread.findByRole("button", { name: "Try again" });
    fireEvent.click(retry);
    await waitFor(() =>
      expect(mark.lastViewedAt).toBe(kind === "reply" ? 301 : 203),
    );
    expect(write).toHaveBeenCalledTimes(2);
    expect(thread.queryByRole("button", { name: "Try again" })).toBeNull();
  },
);

test.each(["scroll", "blur"])(
  "a lost mention stays pending after %s during the queued membership check",
  async (change) => {
    const { row, mark, write, account, focus } = await openInbox(1, 0, true);
    const release = deferred<void>();
    const queued = vi.fn();
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(
      function (this: HTMLElement) {
        return this.matches(".thread-feed") ? 700 : 0;
      },
    );
    write.mockImplementationOnce(async (_team, _root, _at, _signal, sent) => {
      sent?.();
      account.readFollowedThreadState
        .mockResolvedValueOnce({ ...mark, following: true })
        .mockImplementationOnce(async () => {
          queued();
          await release.promise;
          return { ...mark, following: true };
        });
      throw new TypeError("Lost receipt");
    });
    fireEvent.click(row);
    const thread = await pane();
    const feed = (await thread.findByText("Earlier")).closest<HTMLElement>(
      ".thread-feed",
    );
    if (!feed) throw Error("Missing feed");
    fireEvent.focus(window);
    await waitFor(() => expect(queued).toHaveBeenCalledOnce());
    if (change === "scroll") {
      feed.scrollTop = 100;
      fireEvent.scroll(feed);
    } else {
      focus.mockReturnValue(false);
      fireEvent.blur(window);
    }
    await act(async () => release.resolve());
    expect(write).toHaveBeenCalledOnce();
    expect(row.querySelector(".inbox-mention-count")?.textContent).toBe("1");
    const check = { name: "Check read status" };
    expect(thread.getByRole("button", check)).toBeTruthy();
    if (change === "scroll") {
      feed.scrollTop = 400;
      fireEvent.scroll(feed);
    } else {
      focus.mockReturnValue(true);
      fireEvent.focus(window);
    }
    await waitFor(() => expect(mark.lastViewedAt).toBe(203));
    expect(write).toHaveBeenCalledTimes(2);
    expect(thread.queryByRole("button", check)).toBeNull();
  },
);

test.each(["before", "during"])(
  "a tied reply reported %s receipt preparation must appear before dispatch",
  async (phase) => {
    const { account, mark, write, teamRead } = await reopenBeforeList();
    const original = await account.readThreadPage.mock.results.at(-1)?.value;
    const last = original?.replies.at(-1);
    if (!last || !original) throw Error("Missing page");
    const release = deferred<void>();
    const sentOld = vi.fn();
    if (phase === "during") {
      write.mockImplementationOnce(async (_team, _root, _at, _signal, sent) => {
        await release.promise;
        sent?.();
        sentOld();
        return { ...mark };
      });
      mark.unreadReplies = 1;
      await teamRead();
      await waitFor(() => expect(write).toHaveBeenCalledOnce());
    }
    const refreshed = deferred<typeof original>();
    account.readThreadPage.mockReturnValueOnce(refreshed.promise);
    const calls = account.readThreadPage.mock.calls.length;
    mark.unreadReplies = 2;
    await teamRead();
    await act(async () => release.resolve());
    expect(sentOld).not.toHaveBeenCalled();
    expect(write).toHaveBeenCalledTimes(phase === "during" ? 1 : 0);
    await waitFor(() =>
      expect(account.readThreadPage).toHaveBeenCalledTimes(calls + 1),
    );
    await act(async () =>
      refreshed.resolve({
        ...original,
        replies: [
          ...original.replies,
          { ...last, id: "z".repeat(26), message: "Tied" },
        ],
      }),
    );
    await (await pane()).findByText("Tied");
    await waitFor(() => expect(mark.lastViewedAt).toBe(301));
    expect(write).toHaveBeenCalledTimes(phase === "during" ? 2 : 1);
  },
);

test.each(["row", "expired", "unchanged"])(
  "a manual receipt rechecks the signed %s during preparation",
  async (change) => {
    const opened = vi.spyOn(threadInbox, "openThreadInbox");
    const { account, post, mark, row, teamRead, write } = await openInbox(1);
    const release = deferred<void>();
    const sentOld = vi.fn();
    write.mockImplementationOnce(async (_team, _root, at, _signal, sent) => {
      await release.promise;
      sent?.();
      sentOld();
      mark.lastViewedAt = at ?? 142;
      mark.unreadReplies = Number(mark.lastViewedAt < mark.lastReplyAt);
      return { ...mark };
    });
    await markRowRead(row);
    await waitFor(() => expect(write).toHaveBeenCalledOnce());
    if (change !== "unchanged") {
      mark.lastReplyAt = 301;
      mark.lastViewedAt = 301;
      mark.unreadMentions = 0;
    }
    const list = () => ({
      items: [{ ...inboxItem(post), ...mark }],
      nextBefore: null,
    });
    const held = deferred<ReturnType<typeof list>>();
    if (change === "row") await teamRead();
    else {
      const inbox = opened.mock.results.at(-1)?.value;
      if (!inbox) throw Error("Missing inbox");
      account.readFollowedThreads.mockReturnValueOnce(held.promise);
      await act(async () => {
        void inbox.refreshReadState();
      });
      expect(inbox.currentMembership(post.id)).toBeUndefined();
    }
    await act(async () => release.resolve());
    expect(sentOld).not.toHaveBeenCalled();
    if (change !== "row") await act(async () => held.resolve(list()));
    await waitFor(() =>
      expect(mark.lastViewedAt).toBe(change === "unchanged" ? 203 : 301),
    );
    expect(write).toHaveBeenCalledTimes(change === "unchanged" ? 2 : 1);
    expect(row.querySelector(".inbox-mention-count")).toBeNull();
    expect(screen.queryByText("Couldn’t update the read status.")).toBeNull();
  },
);

test.each([2, 3])(
  "a signed count of %i while verifying tied replies only rechecks a changed count",
  async (count) => {
    const { account, mark, write, teamRead } = await reopenBeforeList();
    const original = await account.readThreadPage.mock.results.at(-1)?.value;
    const last = original?.replies.at(-1);
    if (!last || !original) throw Error("Missing page");
    const pageWithTies = (n: number) => ({
      ...original,
      replies: [
        ...original.replies.slice(0, -1),
        ...["a", "b"]
          .slice(0, n)
          .map((id) => ({ ...last, id: id.repeat(26), message: `Tied ${id}` })),
        last,
      ],
    });
    const checked = deferred<typeof original>();
    const calls = account.readThreadPage.mock.calls.length;
    account.readThreadPage
      .mockReturnValueOnce(checked.promise)
      .mockResolvedValue(pageWithTies(2));
    mark.unreadReplies = 2;
    await teamRead();
    await waitFor(() =>
      expect(account.readThreadPage).toHaveBeenCalledTimes(calls + 1),
    );
    mark.unreadReplies = count;
    await teamRead();
    await act(async () => checked.resolve(pageWithTies(count === 3 ? 1 : 0)));
    if (count === 2) {
      expect(account.readThreadPage).toHaveBeenCalledTimes(calls + 1);
      expect(write).not.toHaveBeenCalled();
    } else {
      await (await pane()).findByText("Tied b");
      expect(account.readThreadPage).toHaveBeenCalledTimes(calls + 2);
      await waitFor(() => expect(write).toHaveBeenCalledOnce());
      expect(mark.lastViewedAt).toBe(301);
    }
  },
);
