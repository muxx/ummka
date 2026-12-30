import {
  acks,
  base,
  boot,
  deferred,
  enqueue,
  foreign,
  href,
  namedHref,
  namedPostDestination,
  nativeBack,
  nested,
  observedReadingHistory,
  openSyntheticDesign,
  originPost,
  otherUser,
  pressBack,
  publishedConversation,
  savedPanel,
  savedReturn,
  waitForPublishedReceipt,
} from "./system-post-app.test-utils.ts";

// The native mocks must be installed before the application loads.

import { invoke } from "@tauri-apps/api/core";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { FetchError, ResponseError } from "../../vendor/mattermost/index.js";
import { isMobile, usesMacOSOverlay } from "../build-platform.ts";
import { PostObservationSuperseded } from "../mattermost/message-anchors.ts";
import {
  getCurrentAccountId,
  openAccountRestConnection,
} from "../mattermost/native-rest.ts";
import * as unreadModule from "./live-unread.ts";
import {
  design,
  home,
  other,
  reply,
  root,
  summer,
  user,
  winter,
} from "./navigation-app.test-utils.tsx";
import { readingCollection } from "./published-reading-history.ts";
import * as threadPane from "./ThreadPane.tsx";

test.each([
  { kind: "all" },
  { kind: "pins", channelId: "channel" },
  { kind: "mentions", archivedChannels: false, standalone: true },
  { kind: "reactions", teamId: "team", standalone: false },
] as const)(
  "link history keeps only the $kind source and the current row",
  (source) => {
    const view = {
      ...source,
      opener: document.createElement("button"),
      model: {},
    };
    const row = {
      id: "first",
      ids: ["first", "next"],
      partial: true,
      channelId: "channel",
      scroll: 120,
      offset: 15,
      reading: null,
    };
    expect(readingCollection(undefined, "next", view, row)).toStrictEqual({
      kind: "workspace",
      source,
      row: { ...row, id: "next" },
    });
    expect(row.id).toBe("first");
  },
);

const readingBack = () =>
  screen.findByRole("button", { name: /^Back to link/ });

test("successive published links remember the exact channel and thread origins in reverse order", async () => {
  const sourceHref = href(reply.id);
  const { account } = publishedConversation(
    `[First copy](${sourceHref}) [Second copy](${sourceHref})`,
  );
  await openSyntheticDesign();
  const second = await screen.findByRole("link", { name: "Second copy" });
  const history = observedReadingHistory();
  const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
  act(() => {
    fireEvent.click(second);
    fireEvent.click(second);
  });
  const continuation = await screen.findByRole("link", {
    name: "Continue to the root",
  });
  await waitFor(() =>
    expect(document.activeElement).toBe(continuation.closest("article")),
  );
  expect(history.hasPrevious()).toBe(false);
  expect(account.readPostAnchor.mock.calls.map(([id]) => id)).toEqual([
    reply.id,
  ]);
  hasFocus.mockReturnValue(true);
  continuation.focus();
  fireEvent.click(continuation);
  await waitForPublishedReceipt(root.id);
  const { signal } = new AbortController();
  const thread = await history.prepareReturn(signal);
  expect(thread.kind).toBe("ready");
  if (thread.kind !== "ready") throw new Error("Thread origin unavailable");
  expect(thread.origin).toMatchObject({
    teamId: winter,
    channelId: design,
    rootId: root.id,
    postId: reply.id,
    link: { href: href(root.id), occurrence: 0 },
    reading: { anchors: [{ id: reply.id, offset: 20, published: true }] },
  });
  expect(thread.post.id).toBe(reply.id);
  expect(thread.commit()).toBe(true);
  expect(thread.commit()).toBe(false);
  const channel = await history.prepareReturn(signal);
  expect(channel.kind).toBe("ready");
  if (channel.kind !== "ready") throw new Error("Channel origin unavailable");
  expect(channel.origin).toMatchObject({
    teamId: winter,
    channelId: design,
    rootId: null,
    postId: originPost.id,
    link: { href: sourceHref, occurrence: 1 },
    reading: { anchors: [{ id: originPost.id, offset: 20, published: true }] },
  });
  expect(channel.commit()).toBe(true);
  expect(await history.prepareReturn(signal)).toEqual({ kind: "empty" });
  expect(acks).toEqual([]);
});

test("a link from Reactions returns to the focused post and then to its original row", async () => {
  const { account, source } = publishedConversation(
    `[Open reply](${href(reply.id)})`,
  );
  account.readReceivedReactions.mockResolvedValue({
    membership: "0",
    items: [{ post: source, at: 100 }],
    next: null,
  });
  await openSyntheticDesign();
  const reactions = screen.queryByRole("button", {
    name: /Reactions to my messages/,
  });
  if (reactions) fireEvent.click(reactions);
  else {
    fireEvent.click(
      screen.getByRole("button", { name: /Mentions and reactions/ }),
    );
    fireEvent.click(await screen.findByRole("tab", { name: "Reactions" }));
  }
  const row = () => screen.findByRole("button", { name: /Open reply/ });
  fireEvent.click(await row());
  await waitForPublishedReceipt(source.id);
  const link = () => screen.getByRole("link", { name: "Open reply" });
  fireEvent.click(link());
  await waitForPublishedReceipt(reply.id);
  fireEvent.click(await readingBack());
  await waitFor(() => expect(document.activeElement).toBe(link()));
  fireEvent.click(
    await screen.findByRole("button", { name: "Back to reactions" }),
  );
  const restored = await row();
  await waitFor(() => expect(document.activeElement).toBe(restored));
  expect(restored.getAttribute("aria-current")).toBe("true");
});

test("returning to a link in a pinned post keeps a single action back to its row", async () => {
  const { account, source } = publishedConversation(
    `[Open reply](${href(reply.id)})`,
  );
  account.readPinnedChannelPosts.mockResolvedValue({
    items: [
      {
        id: source.id,
        channelId: source.channelId,
        message: source.message,
        cards: [],
      },
    ],
    firstInaccessiblePostTime: 0,
  });
  await openSyntheticDesign();
  fireEvent.click(await screen.findByRole("button", { name: "Channel info" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Pinned messages" }),
  );
  const pinnedRow = () => screen.findByRole("button", { name: /Open reply/ });
  fireEvent.click(await pinnedRow());
  await waitForPublishedReceipt(source.id);
  const firstBack = await screen.findByRole("button", {
    name: "Back to pinned messages",
  });
  const firstBar = firstBack.closest<HTMLElement>(".collection-result-steps");
  if (!firstBar) throw Error("Missing initial Pins traversal bar");
  const steps = within(firstBar);
  expect(steps.getByText("1 of 1", { exact: true })).toBeTruthy();
  expect(
    steps.getByRole("button", { name: "Previous in list" }),
  ).toHaveProperty("disabled", true);
  expect(steps.getByRole("button", { name: "Next in list" })).toHaveProperty(
    "disabled",
    true,
  );
  const sourceLink = () => screen.getByRole("link", { name: "Open reply" });
  fireEvent.click(sourceLink());
  await waitForPublishedReceipt(reply.id);
  fireEvent.click(await readingBack());
  await waitFor(() => expect(document.activeElement).toBe(sourceLink()));

  const back = await screen.findByRole("button", {
    name: "Back to pinned messages",
  });
  const bar = back.closest<HTMLElement>(".collection-result-steps");
  if (!bar) throw Error("Missing shared return bar for Pins");
  expect(within(bar).getAllByRole("button")).toEqual([back]);
  fireEvent.click(back);
  const restored = await pinnedRow();
  await waitFor(() => expect(document.activeElement).toBe(restored));
});

test.each(["published", "system"] as const)(
  "Back to link cannot use its previous source while a %s destination awaits acknowledgement",
  async (kind) => {
    const { account } = publishedConversation(
      `[Start reading](${href(reply.id)})`,
    );
    await openSyntheticDesign();
    fireEvent.click(await screen.findByRole("link", { name: "Start reading" }));
    await waitForPublishedReceipt(reply.id);
    expect((await readingBack()).getAttribute("aria-disabled")).toBeNull();

    const focus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    if (kind === "published") {
      fireEvent.click(
        screen.getByRole("link", { name: "Continue to the root" }),
      );
    } else enqueue("1", href(root.id));
    await waitFor(() =>
      expect((document.activeElement as HTMLElement).dataset.postId).toBe(
        root.id,
      ),
    );
    const back = await readingBack();
    expect(back.getAttribute("aria-disabled")).toBe("true");
    expect(back.tabIndex).toBe(-1);
    expect(fireEvent.pointerDown(back)).toBe(false);
    const reads = account.readPostDestination.mock.calls.length;
    await act(async () => {
      fireEvent.click(back);
      if (usesMacOSOverlay)
        fireEvent.keyDown(window, {
          metaKey: true,
          key: "[",
          code: "BracketLeft",
        });
      else if (process.env.TAURI_ENV_PLATFORM === "android") nativeBack?.();
      else fireEvent.keyDown(window, { altKey: true, key: "ArrowLeft" });
    });
    expect(account.readPostDestination).toHaveBeenCalledTimes(reads);
    expect(acks).toEqual([]);

    focus.mockReturnValue(true);
    fireEvent(window, new Event("focus"));
    await waitForPublishedReceipt(root.id);
    if (kind === "system")
      await waitFor(() =>
        expect(acks).toEqual([{ id: "1", row: root.id, thread: false }]),
      );
    if (kind === "system") {
      const earlier = await screen.findByRole("button", {
        name: /^Back: .*Design/,
      });
      fireEvent.click(earlier);
      await screen.findByRole("link", { name: "Continue to the root" });
    }
    const ready = await readingBack();
    expect(ready.getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(ready);
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("link", {
          name: kind === "published" ? "Continue to the root" : "Start reading",
        }),
      ),
    );
  },
);

function overrideReadingBounds(
  bounds: (element: HTMLElement) => DOMRect | undefined,
) {
  const rect = vi.mocked(HTMLElement.prototype.getBoundingClientRect);
  const measure = rect.getMockImplementation();
  if (!measure) throw Error("Missing timeline measurements");
  rect.mockImplementation(function (this: HTMLElement) {
    return bounds(this) ?? measure.call(this);
  });
}

test("returning to an expanded reply reopens the message before focusing its link", async () => {
  overrideReadingBounds((element) => {
    if (element.matches(".post-body-disclosure-content"))
      return new DOMRect(
        0,
        0,
        400,
        element.closest(`[data-post-id="${reply.id}"]`) ? 900 : 40,
      );
  });
  publishedConversation(`[Open reply](${href(reply.id)})`);
  await openSyntheticDesign();
  fireEvent.click(await screen.findByRole("link", { name: "Open reply" }));
  await waitForPublishedReceipt(reply.id);
  fireEvent.click(
    await screen.findByRole("button", { name: "Show full message" }),
  );
  fireEvent.click(screen.getByRole("link", { name: "Continue to the root" }));
  await waitForPublishedReceipt(root.id);
  fireEvent.click(await readingBack());
  await waitFor(() => {
    expect(document.activeElement?.textContent).toBe("Continue to the root");
    expect(
      screen
        .getByRole("button", { name: "Collapse message" })
        .getAttribute("aria-expanded"),
    ).toBe("true");
  });
});

test("returning to a moved link scrolls the clipped edge into view", async () => {
  let top = 30;
  overrideReadingBounds((element) => {
    if (element.matches("a") && element.textContent === "Open reply") {
      const pane = element.closest(".timeline-scroll");
      return new DOMRect(0, top - (pane?.scrollTop ?? 0), 120, 20);
    }
  });
  publishedConversation(`[Open reply](${href(reply.id)})`);
  await openSyntheticDesign();
  fireEvent.click(await screen.findByRole("link", { name: "Open reply" }));
  await waitForPublishedReceipt(reply.id);
  top = 491;
  fireEvent.click(await readingBack());
  await waitFor(() => {
    const link = screen.getByRole("link", { name: "Open reply" });
    expect(document.activeElement).toBe(link);
    // Scroll correction rounds outwards so the last pixel is visible.
    const bottom = link.getBoundingClientRect().bottom;
    expect(bottom).toBeLessThanOrEqual(500);
    expect(bottom).toBeGreaterThan(499);
  });
});

test("the reading action restores the reply and exact duplicate link, with both drafts", async () => {
  const destination = href(reply.id);
  const { account } = publishedConversation(
    `[First copy](${destination}) [Second copy](${destination})`,
  );
  Object.assign(account, {
    readOwnProfileEditability: vi
      .fn()
      .mockRejectedValue(new Error("Profile unavailable")),
  });
  await openSyntheticDesign();
  expect(screen.queryByRole("button", { name: /^Back to link/ })).toBeNull();
  fireEvent.click(await screen.findByRole("link", { name: "Second copy" }));
  await waitForPublishedReceipt(reply.id);
  fireEvent.click(
    await screen.findByRole("link", { name: "Continue to the root" }),
  );
  await waitForPublishedReceipt(root.id);
  const back = await readingBack();
  const accountOpener = screen.getByRole("button", { name: "Account" });
  fireEvent.click(accountOpener);
  const overlay = within(screen.getByRole("dialog"));
  fireEvent.click(overlay.getByRole("button", { name: "My profile" }));
  expect(screen.getByRole("dialog", { name: "Edit profile" })).toBeTruthy();
  const reads = account.readPostAnchor.mock.calls.length;
  if (isMobile) {
    pressBack();
  } else {
    fireEvent.keyDown(
      document.activeElement ?? document.body,
      usesMacOSOverlay
        ? { code: "BracketLeft", key: "[", metaKey: true }
        : { code: "ArrowLeft", key: "ArrowLeft", altKey: true },
    );
    expect(account.readPostAnchor.mock.calls).toHaveLength(reads);
    pressBack();
  }
  await waitFor(() => {
    expect(screen.queryByRole("dialog", { name: "Edit profile" })).toBeNull();
    expect(document.activeElement?.textContent).toMatch(/My profile/);
  });
  pressBack();
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  fireEvent.click(back);
  const replyLink = () =>
    screen.getByRole("link", { name: "Continue to the root" });
  await waitFor(() => expect(document.activeElement).toBe(replyLink()));
  const reappearedReply = replyLink().closest(".channels-thread");
  expect(reappearedReply?.querySelector("textarea")?.value).toBe(
    "Unfinished reply",
  );
  if (!isMobile)
    expect(
      screen.getByRole<HTMLTextAreaElement>("textbox", {
        name: "Message #Design…",
      }).value,
    ).toBe("Target draft");

  fireEvent.click(await readingBack());
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("link", { name: "Second copy" }),
    ),
  );
  expect(
    screen.getByRole<HTMLTextAreaElement>("textbox", {
      name: "Message #Design…",
    }).value,
  ).toBe("Target draft");
  expect(screen.queryByRole("button", { name: /^Back to link/ })).toBeNull();
});

test.each(["edited", "unavailable", "retry", "cancel"] as const)(
  "the workspace handles a return to a source that is %s",
  async (outcome) => {
    const { account, source } = publishedConversation(
      `[Open reply](${href(reply.id)})`,
    );
    await openSyntheticDesign();
    fireEvent.click(await screen.findByRole("link", { name: "Open reply" }));
    await waitForPublishedReceipt(reply.id);
    let delivered: (() => void) | undefined;
    let verificationSignal: AbortSignal | undefined;
    const read = account.readPostAnchor.getMockImplementation();
    account.readPostAnchor.mockImplementation(async (id, signal) => {
      if (id !== source.id || !read) throw new Error("Unexpected verification");
      if (outcome === "cancel") {
        verificationSignal = signal;
        await new Promise<void>((resolve) => {
          delivered = resolve;
        });
      }
      if (outcome === "unavailable")
        throw new ResponseError(new Response(null, { status: 404 }));
      if (outcome === "retry") throw new TypeError("Network interrupted");
      const anchor = await read(id, signal);
      if (!anchor.post) throw Error("Missing the verified fixture post");
      const message = "New verified text from the server";
      return {
        ...anchor,
        rootId: source.rootId,
        post: { ...source, message, editAt: 700, updateAt: 700 },
      };
    });
    const back = await readingBack();
    fireEvent.click(back);
    fireEvent.click(back);
    if (outcome === "edited") {
      const current = await screen.findByText(
        "New verified text from the server",
      );
      const row = current.closest("article");
      await screen.findByText(
        "The link is gone because the message was edited",
      );
      expect(document.activeElement).toBe(row);
      expect(screen.queryByRole("link", { name: "Open reply" })).toBeNull();
    } else if (outcome === "unavailable") {
      const status = await screen.findByText("Message unavailable");
      await waitFor(() => expect(document.activeElement).toBe(status));
      expect(
        screen.queryByRole("button", { name: /^Back to link/ }),
      ).toBeNull();
      expect(
        screen.getByText("Continue to the root").closest(".thread-feed"),
      ).toBeTruthy();
    } else if (outcome === "retry") {
      const retry = await screen.findByRole("button", { name: "Try again" });
      expect(document.activeElement).toBe(retry);
      expect(
        account.readPostAnchor.mock.calls.filter(([id]) => id === source.id),
      ).toHaveLength(1);
      if (!read) throw new Error("Missing anchor");
      account.readPostAnchor.mockImplementation(read);
      fireEvent.click(retry);
      await waitFor(() =>
        expect(document.activeElement).toBe(
          screen.getByRole("link", { name: "Open reply" }),
        ),
      );
    } else {
      await waitFor(() => expect(delivered).toBeDefined());
      if (isMobile)
        fireEvent.click(screen.getByRole("button", { name: "Open channels" }));
      fireEvent.click(screen.getByRole("button", { name: /^(# )?Home$/ }));
      expect(verificationSignal?.aborted).toBe(true);
      await act(async () => delivered?.());
      await screen.findByRole("textbox", { name: "Message #Home…" });
      expect(
        screen.queryByRole("button", { name: /^Back to link/ }),
      ).toBeNull();
      expect(
        screen.queryByText("New verified text from the server"),
      ).toBeNull();
    }
  },
);

test("Back follows links before Saved restores the original row after a same-account team jump", async () => {
  const { account, source } = publishedConversation(
    `[Open reply](${href(reply.id)})`,
    true,
  );
  account.readSavedPosts.mockResolvedValue({
    items: [
      {
        id: source.id,
        channelId: source.channelId,
        message: source.message,
        userId: source.userId,
        createAt: source.createAt,
        cards: [],
      },
    ],
    firstInaccessiblePostTime: 0,
  });
  fireEvent.click(
    await screen.findByRole("button", { name: "Saved messages" }),
  );
  fireEvent.click(
    await within(await savedPanel()).findByRole("button", {
      name: /Open reply/,
    }),
  );
  await waitForPublishedReceipt(source.id);
  const sourceRow = document.activeElement;
  if (!(sourceRow instanceof HTMLElement))
    throw new Error("Missing opened Saved post");
  fireEvent.click(within(sourceRow).getByRole("link", { name: "Open reply" }));
  await waitForPublishedReceipt(reply.id);
  await readingBack();
  expect((await account.readJoinedTeams())?.selectedTeam).toBe(summer);
  fireEvent.click(
    await screen.findByRole("link", { name: "Continue to the root" }),
  );
  await waitForPublishedReceipt(root.id);
  expect(
    screen.queryByRole("button", { name: "Back to saved messages" }),
  ).toBeNull();
  fireEvent.click(await readingBack());
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("link", { name: "Continue to the root" }),
    ),
  );
  fireEvent.click(await readingBack());
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("link", { name: "Open reply" }),
    ),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Back to saved messages" }),
  );
  const row = await within(await savedPanel()).findByRole("button", {
    name: /Open reply/,
  });
  await waitFor(() => expect(document.activeElement).toBe(row));
  expect(row.getAttribute("aria-current")).toBe("true");
  expect(account.selectJoinedTeam.mock.calls).toEqual([[summer], [winter]]);
  expect(screen.queryByRole("button", { name: /^Back to link/ })).toBeNull();
});

function refuseRoot(account: ReturnType<typeof boot>["account"]) {
  account.notifyChannelHistoryChanged(
    design,
    undefined,
    [],
    undefined,
    undefined,
    [{ kind: "body", postId: root.id }],
  );
}

test.each([
  { cross: false, status: 0 },
  { cross: false, status: 0, saved: "offline" },
  { cross: true, status: 0, saved: "offline" },
  { cross: false, status: 0, saved: "slow" },
  { cross: false, status: 0, saved: "verified edit" },
  { cross: false, status: 0, saved: "verified edit after typing" },
  { cross: true, status: 0, saved: "projection during recovery" },
  { cross: true, status: 0, saved: "withheld projection during recovery" },
  { cross: true, status: 0, saved: "superseded probe during recovery" },
  { cross: true, status: 0, saved: "withheld local reply" },
  { cross: true, status: 0, saved: "deleted local root" },
  { cross: false, status: 0, saved: "deleted local root" },
  { cross: false, status: 0, saved: "expired" },
  { cross: true, status: 0, saved: "expired" },
  { cross: true, status: 0, saved: "disconnect during recovery" },
  { cross: true, status: 0, saved: "unreachable during recovery" },
  { cross: true, status: 0, saved: "deleted during recovery" },
  { cross: true, status: 0, saved: "superseded during recovery" },
  { cross: false, status: 0, saved: "removed" },
  { cross: false, status: 0, saved: "reopen" },
  { cross: false, status: 404, saved: "withdrawn" },
  { cross: true, status: 0, saved: "offline miss" },
  { cross: true, status: 0, saved: "revoked", unread: "denied" },
  { cross: false, status: 0, probeResult: "storage failure" },
  { cross: false, status: 0, probeResult: "unrelated deletion" },
  { cross: false, status: 0, probeResult: "hidden elsewhere" },
  { cross: false, status: 0, probeResult: "withheld" },
  { cross: false, status: 0, probeResult: "live refusal" },
  { cross: false, status: 0, probeResult: "channel" },
  { cross: false, status: 0, probeResult: "root" },
  { cross: false, status: 0, probeResult: "deleted" },
  { cross: true, status: 0 },
  { cross: true, status: 404 },
  { cross: true, status: 0, unread: "neighbor" },
  { cross: true, status: 0, unread: "empty" },
  { cross: true, status: 0, unread: "denied" },
  { cross: true, status: 0, unread: "large first page" },
  { cross: true, status: 0, unread: "large second page" },
])(
  "a published link from a followed discussion returns to its origin (cross-team $cross, status $status, Unread after return $unread, probe $probeResult, history $saved)",
  async ({ cross, status, unread, probeResult, saved }) => {
    const { account, targetInfo } = boot({ cross });
    const inboxRoot = { ...root, channelId: cross ? other : design };
    const initial = {
      ...originPost,
      channelId: home,
      message: "Home reading place",
    };
    const destination = {
      ...originPost,
      channelId: cross || probeResult === "withheld" ? design : other,
      id: "w".repeat(26),
      message: "The linked post",
    };
    const continued = {
      ...reply,
      channelId: inboxRoot.channelId,
      message: `[First occurrence](${href(destination.id)}) [Second occurrence](${href(destination.id)})`,
    };
    const posts = new Map(
      [inboxRoot, continued, destination].map((post) => [post.id, post]),
    );
    const followed = {
      id: root.id,
      post: inboxRoot,
      participantIds: [],
      replyCount: 1,
      lastReplyAt: reply.createAt,
      lastViewedAt: reply.createAt - Number(Boolean(unread)),
      unreadReplies: Number(Boolean(unread)),
      unreadMentions: 0,
      isUrgent: false,
    };
    const large = unread?.startsWith("large");
    const openerIndex = unread === "large second page" ? 30 : 0;
    const pageSize = 25;
    const remaining = 300;
    const earlier = { name: "Show earlier discussions" };
    const rowId = (index: number) => String(index + 1).padStart(26, "0");
    const rowName = (index: number) => `Discussion ${index}`;
    let initialList = true;
    let read = false;
    let following = true;
    let returnAttempted = false;
    let releasePage = () => {};
    const waitForPage = new Promise<void>((resolve) => {
      releasePage = resolve;
    });
    account.readFollowedThreadTotals.mockImplementation(async (teamId) => ({
      total: teamId === winter ? (large ? remaining + 1 : 2) : 0,
      totalUnreadThreads:
        teamId === winter
          ? large
            ? remaining + Number(!read)
            : Number(Boolean(unread && (!read || unread !== "empty")))
          : 0,
      totalUnreadMentions: 0,
      totalUnreadUrgentMentions: 0,
    }));
    account.markFollowedThreadRead.mockImplementation(async (_team, id, at) => {
      const lastViewedAt = (typeof at === "function" ? at() : at) ?? Date.now();
      read = true;
      return { id, lastViewedAt, unreadReplies: 0, unreadMentions: 0 };
    });
    account.setThreadFollowing.mockImplementation(
      async (_team, _post, next) => {
        following = next;
      },
    );
    account.readFollowedThreads.mockImplementation(async (query, signal) => {
      const { before } = query;
      if (query.teamId !== winter) return { items: [], nextBefore: null };
      if (unread) {
        if (!query.unread)
          return { items: following ? [followed] : [], nextBefore: null };
        if (large) {
          const cursor = before ? Number(before) : 0;
          const start = cursor + Number(!read && cursor > openerIndex);
          const total = remaining + Number(!read);
          const items = Array.from(
            { length: Math.min(pageSize, total - start) },
            (_, offset) => {
              const index = start + offset;
              if (!read && index === openerIndex) return followed;
              const number = !read && index > openerIndex ? index - 1 : index;
              const id = rowId(number);
              return {
                ...followed,
                id,
                post: { ...initial, id, message: `Discussion ${number}` },
              };
            },
          );
          return {
            items,
            nextBefore:
              items.length === pageSize ? (items.at(-1)?.id ?? null) : null,
          };
        }
        if (!read) return { items: [followed], nextBefore: null };
        if (unread === "denied" && returnAttempted) {
          await waitForPage;
          signal?.throwIfAborted();
          return { items: [{ ...followed, post: null }], nextBefore: null };
        }
        return {
          items:
            unread === "neighbor"
              ? [{ ...followed, id: initial.id, post: initial }]
              : [],
          nextBefore: null,
        };
      }
      if (cross && !initialList && !before)
        return {
          items: [{ ...followed, id: initial.id, post: initial }],
          nextBefore: initial.id,
        };
      initialList = false;
      return { items: [followed], nextBefore: null };
    });
    account.readPostDestination.mockImplementation(async (postId) => ({
      ...targetInfo,
      postId,
      team:
        postId === destination.id
          ? targetInfo.team
          : { ...targetInfo.team, id: winter, displayName: "Winter" },
      channel: {
        ...targetInfo.channel,
        id:
          postId === destination.id
            ? destination.channelId
            : inboxRoot.channelId,
      },
    }));
    account.readPostAnchor.mockImplementation(async (id) => {
      if (probeResult === "withheld" && id === destination.id)
        account.notifyChannelHistoryChanged(design, undefined, [
          { ...destination, kind: "save", rootId: null, messageSource: null },
        ]);
      if (returnAttempted && id === continued.id) {
        if (saved === "deleted during recovery")
          throw new ResponseError(new Response(null, { status: 404 }));
        if (saved?.startsWith("superseded"))
          throw new PostObservationSuperseded();
      }
      if (returnAttempted && status && id === continued.id)
        throw new ResponseError(new Response(null, { status }));
      const post = posts.get(id);
      if (!post) throw new Error("Unexpected post");
      return {
        postId: id,
        channelId: post.channelId,
        rootId: post.rootId,
        post,
      };
    });
    account.readChannelWindow.mockImplementation(async ({ channelId }) => ({
      posts: [initial, inboxRoot, destination].filter(
        (post) => post.channelId === channelId,
      ),
      newer: { kind: "end" },
      older: { kind: "end" },
      firstInaccessiblePostTime: 0,
    }));
    account.readThreadPage.mockImplementation(async () => ({
      kind: "page",
      root: {
        ...inboxRoot,
        messageSource: undefined,
        rootId: "",
        deleteAt: 0,
        isFollowing: following,
      },
      replies: [{ ...continued, messageSource: undefined, deleteAt: 0 }],
      next: null,
    }));
    const channelField = { name: "Message #Home…" };
    const replyField = { name: "Reply in thread…" };
    const channelDraft = "Fresh channel draft before opening Threads";
    const replyDraft = "Fresh reply draft before following the link";
    await screen.findByText(initial.message);
    fireEvent.change(await screen.findByRole("textbox", channelField), {
      target: { value: channelDraft },
    });
    await waitFor(() =>
      expect(account.saveDraft).toHaveBeenCalledWith(
        expect.objectContaining({ channelId: home, message: channelDraft }),
      ),
    );
    expect((await account.readTeamSidebar(winter))?.selectedChannel).toBe(home);
    fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
    if (unread)
      fireEvent.click(await screen.findByRole("tab", { name: /^Unread/ }));
    if (large && openerIndex >= pageSize)
      fireEvent.click(await screen.findByRole("button", earlier));
    const selectedRow = await screen.findByRole("button", {
      name: /Published root/,
    });
    fireEvent.click(selectedRow);
    fireEvent.change(await screen.findByRole("textbox", replyField), {
      target: { value: replyDraft },
    });
    await waitFor(() =>
      expect(account.saveDraft).toHaveBeenCalledWith(
        expect.objectContaining({ rootId: root.id, message: replyDraft }),
      ),
    );
    if (unread)
      await waitFor(() => {
        expect(account.markFollowedThreadRead).toHaveBeenCalledOnce();
        expect(selectedRow.hasAttribute("data-unread")).toBe(false);
        expect(selectedRow.getAttribute("aria-current")).toBe("true");
      });
    const exactLink = () =>
      screen.getByRole("link", { name: "Second occurrence" });
    await screen.findByRole("link", { name: "Second occurrence" });
    const sourceHref = exactLink().getAttribute("href");
    expect(
      screen
        .getByRole("link", { name: "First occurrence" })
        .getAttribute("href"),
    ).toBe(sourceHref);
    const probe = vi.fn();
    const started = deferred();
    const held = deferred();
    if (probeResult === "withheld") {
      await act(async () =>
        account.notifyChannelHistoryChanged(
          design,
          undefined,
          [],
          undefined,
          undefined,
          [{ kind: "body", postId: destination.id }],
        ),
      );
    } else if (probeResult) {
      const read = account.readThreadWindow.getMockImplementation();
      account.readThreadWindow.mockImplementation(async (query, options) => {
        if (
          query.rootId === inboxRoot.id &&
          query.position.kind === "around" &&
          query.position.postId === destination.id
        ) {
          probe();
          if (probeResult === "storage failure")
            throw Error("Local storage unavailable");
          if (probeResult === "hidden elsewhere")
            return { kind: "unavailable", reason: "reply" };
          if (
            probeResult === "channel" ||
            probeResult === "root" ||
            probeResult === "deleted"
          )
            return { kind: "unavailable", reason: probeResult };
          started.resolve();
          await held.promise;
          return { kind: "missing" };
        }
        if (!read) throw Error("Missing history fixture");
        return read(query, options);
      });
    }
    fireEvent.click(exactLink());
    if (
      probeResult === "unrelated deletion" ||
      probeResult === "live refusal"
    ) {
      await started.promise;
      await act(async () => {
        if (probeResult === "live refusal") refuseRoot(account);
        else
          account.notifyChannelHistoryChanged(design, undefined, [
            { kind: "remove", channelId: design, id: "x".repeat(26) },
          ]);
        held.resolve();
      });
    }
    await waitForPublishedReceipt(destination.id);
    if (probeResult) {
      expect(
        account.readPostDestination.mock.calls.some(
          ([id]) => id === destination.id,
        ),
      ).toBe(true);
      expect(
        account.readPostAnchor.mock.calls.some(([id]) => id === destination.id),
      ).toBe(true);
      if (probeResult !== "withheld") expect(probe).toHaveBeenCalledOnce();
      if (
        probeResult === "channel" ||
        probeResult === "root" ||
        probeResult === "deleted" ||
        probeResult === "live refusal" ||
        probeResult === "withheld"
      )
        return;
    }
    if (!cross)
      await waitFor(() =>
        expect(selectedRow.closest("[hidden]")).not.toBeNull(),
      );
    else expect((await account.readJoinedTeams())?.selectedTeam).toBe(summer);

    const beforeReturn = account.readFollowedThreads.mock.calls.length;
    const returnPageStart = account.readThreadPage.mock.calls.length;
    const restoreCursors = () =>
      account.readFollowedThreads.mock.calls
        .slice(beforeReturn)
        .map(([query]) => query.before);
    // Keep the original signed fallback scenarios, including both cursors,
    // a missing target and the list denying access after returning.
    const refused =
      saved === "withheld local reply" || saved === "deleted local root";
    const offline =
      refused ||
      saved === "offline" ||
      saved === "offline miss" ||
      saved === "expired";
    const edit = saved?.startsWith("verified edit");
    const projectionRefused = saved?.endsWith("projection during recovery");
    const superseded = saved?.startsWith("superseded");
    const localProbe = saved === "superseded probe during recovery";
    if (projectionRefused) {
      const readPage = account.readThreadPage.getMockImplementation();
      if (!readPage) throw Error("Missing page fixture");
      account.readThreadPage.mockImplementation(async (...args) => {
        account.readThreadWindow.mockResolvedValue({
          kind: "unavailable",
          reason:
            saved === "withheld projection during recovery"
              ? "reply"
              : "deleted",
        });
        return readPage(...args);
      });
    }
    const disconnect = saved === "disconnect during recovery";
    const unreachable = saved === "unreachable during recovery";
    if (unreachable)
      account.readThreadPage.mockRejectedValueOnce(
        new TypeError("Failed to fetch"),
      );
    if (disconnect) {
      const readPage = account.readThreadPage.getMockImplementation();
      if (!readPage) throw Error("Missing page fixture");
      account.readThreadPage.mockImplementationOnce(async (...args) => {
        await held.promise;
        return readPage(...args);
      });
    }
    const Pane = threadPane.ThreadPane;
    const delayed =
      refused || saved === "expired" || saved?.endsWith("during recovery")
        ? vi.spyOn(threadPane, "ThreadPane").mockImplementation((props) => (
            <Pane
              {...props}
              takeThreadSeed={
                props.takeThreadSeed &&
                (() => {
                  account.readThreadWindow.mockResolvedValueOnce(
                    refused || localProbe
                      ? {
                          kind: "unavailable",
                          reason:
                            localProbe || saved === "withheld local reply"
                              ? "reply"
                              : "deleted",
                        }
                      : { kind: "missing" },
                  );
                  return undefined;
                })
              }
            />
          ))
        : undefined;
    if (!saved || saved === "offline miss")
      account.readThreadWindow.mockResolvedValueOnce({ kind: "missing" });
    if (edit || saved === "slow" || saved === "withdrawn") {
      const readDestination =
        account.readPostDestination.getMockImplementation();
      if (!readDestination) throw Error("Missing destination fixture");
      account.readPostDestination.mockImplementation(async (...args) => {
        await held.promise;
        return readDestination(...args);
      });
    }
    const checks = account.readPostDestination.mock.calls.length;
    const marks = account.markFollowedThreadRead.mock.calls.length;
    if (offline) changeNetwork(false);
    returnAttempted = true;
    const back = await readingBack();
    if (isMobile && offline) pressBack();
    else fireEvent.click(back);
    if (delayed) {
      try {
        if (disconnect) {
          await waitFor(() =>
            expect(account.readThreadPage.mock.calls.length).toBeGreaterThan(
              returnPageStart,
            ),
          );
          changeNetwork(false);
          await act(async () => held.resolve());
        }
        await screen.findByText(
          refused || projectionRefused || saved === "deleted during recovery"
            ? "Message unavailable"
            : unreachable || superseded
              ? "Couldn’t go back"
              : "Couldn’t go back: you’re offline",
        );
        expect(
          screen.queryByRole("link", { name: "Second occurrence" }),
        ).toBeNull();
        expect(await screen.findByText(destination.message)).toBeTruthy();
        expect((await account.readJoinedTeams())?.selectedTeam).toBe(
          cross ? summer : winter,
        );
        if (
          refused ||
          projectionRefused ||
          saved === "deleted during recovery"
        ) {
          expect(observedReadingHistory().getSnapshot()).toBeUndefined();
          if (refused) {
            expect(account.readPostDestination).toHaveBeenCalledTimes(checks);
            changeNetwork(true);
          }
          return;
        }
        expect(observedReadingHistory().getSnapshot()?.postId).toBe(
          continued.id,
        );
        if (superseded) return;
        if (disconnect) {
          changeNetwork(true);
          return;
        }
      } finally {
        delayed.mockRestore();
      }
      fireEvent.click(
        await screen.findByRole("button", {
          name: "Try again",
          description: /Couldn’t go back/,
        }),
      );
    }
    if (saved === "offline miss") {
      await screen.findByText("Couldn’t go back: you’re offline");
      expect(screen.getByText(destination.message)).toBeTruthy();
      expect((await account.readJoinedTeams())?.selectedTeam).toBe(summer);
      expect(account.readPostDestination).toHaveBeenCalledTimes(checks);
      fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    }
    if (status && !saved) {
      const note = await screen.findByText("Message unavailable", {
        exact: true,
      });
      expect(document.activeElement).toBe(note);
      expect((await account.readJoinedTeams())?.selectedTeam).toBe(summer);
      expect(screen.getByText(destination.message)).toBeTruthy();
      expect(
        screen.queryByRole("link", { name: "Second occurrence" }),
      ).toBeNull();
      return;
    }
    await waitFor(() => {
      const link = exactLink();
      expect(link.getAttribute("href")).toBe(sourceHref);
      expect(document.activeElement).toBe(link);
      expect(link.closest(".thread-feed")).toBeTruthy();
      const list = screen.queryByRole("button", { name: /Published root/ });
      if (offline && cross) return;
      if (unread) expect(list).toBeNull();
      else expect(list?.closest("[hidden]")).toBeNull();
    });
    expect((await account.readTeamSidebar(winter))?.selectedChannel).toBe(home);
    if (saved === "reopen") {
      pressBack();
      const row = await screen.findByRole("button", { name: /Published root/ });
      await waitFor(() => expect(document.activeElement).toBe(row));
      changeNetwork(false);
      account.readThreadWindow.mockResolvedValue({
        kind: "ready",
        root: inboxRoot,
        replies: [{ ...continued, message: "Ordinary discussion window" }],
        up: { kind: "end" },
        down: { kind: "end" },
      });
      fireEvent.click(row);
      expect(
        await screen.findByText("Ordinary discussion window"),
      ).toBeTruthy();
      changeNetwork(true);
      return;
    }
    if (saved === "removed") {
      const field = await screen.findByRole<HTMLTextAreaElement>(
        "textbox",
        replyField,
      );
      field.setSelectionRange(2, 8);
      act(() =>
        account.notifySourceChanged(inboxRoot.channelId, {
          kind: "deleted",
          postId: inboxRoot.id,
          rootId: null,
        }),
      );
      await waitFor(() => expect(field.readOnly).toBe(true));
      expect(screen.getByRole("textbox", replyField)).toBe(field);
      expect(field.value).toBe(replyDraft);
      expect([field.selectionStart, field.selectionEnd]).toEqual([2, 8]);
      return;
    }
    if (saved === "withdrawn") {
      await act(async () => held.resolve());
      await waitFor(() =>
        expect(
          screen.queryByRole("link", { name: "Second occurrence" }),
        ).toBeNull(),
      );
      expect((await account.readTeamSidebar(winter))?.selectedChannel).toBe(
        home,
      );
      return;
    }
    if (edit) {
      const field = await screen.findByRole<HTMLTextAreaElement>(
        "textbox",
        replyField,
      );
      const typing = saved === "verified edit after typing";
      if (typing) field.focus();
      const changed = {
        ...continued,
        message: "Edited source without the link",
        updateAt: continued.updateAt + 1,
      };
      account.readThreadPage.mockResolvedValue({
        kind: "page",
        root: {
          ...inboxRoot,
          messageSource: undefined,
          rootId: "",
          deleteAt: 0,
        },
        replies: [{ ...changed, messageSource: undefined, deleteAt: 0 }],
        next: null,
      });
      account.readThreadWindow.mockResolvedValue({
        kind: "ready",
        root: inboxRoot,
        replies: [changed],
        up: { kind: "end" },
        down: { kind: "end" },
      });
      await act(async () => held.resolve());
      const text = await screen.findByText(changed.message);
      expect(
        document.activeElement === (typing ? field : text.closest("article")),
      ).toBe(true);
      if (!typing)
        await screen.findByText(
          "The link is gone because the message was edited",
        );
      return;
    }
    if (offline || saved === "slow") {
      if (offline)
        expect(account.readPostDestination).toHaveBeenCalledTimes(checks);
      expect(account.markFollowedThreadRead).toHaveBeenCalledTimes(marks);
      expect(account.readThreadWindow).toHaveBeenCalledWith(
        expect.objectContaining({
          teamId: winter,
          channelId: inboxRoot.channelId,
          rootId: root.id,
          position: { kind: "around", postId: continued.id },
        }),
        expect.anything(),
      );
      expect(account.readThreadPage.mock.calls.length).toBe(returnPageStart);
      expect(
        (await screen.findByRole<HTMLTextAreaElement>("textbox", replyField))
          .value,
      ).toBe(replyDraft);
      if (offline) changeNetwork(true);
      else await act(async () => held.resolve());
      await waitFor(() =>
        expect(account.readThreadPage.mock.calls.length).toBeGreaterThan(
          returnPageStart,
        ),
      );
      return;
    }
    if (!cross) {
      await waitFor(() =>
        expect(
          account.readThreadPage.mock.calls
            .slice(returnPageStart)
            .map(([query]) => query),
        ).toEqual(
          ["up", "down"].map((direction) =>
            expect.objectContaining({
              rootId: inboxRoot.id,
              direction,
              cursor: { id: continued.id, createAt: continued.createAt },
            }),
          ),
        ),
      );
    }
    if (!unread)
      expect(
        account.readFollowedThreads.mock.calls.map(([{ teamId, before }]) => [
          teamId,
          before,
        ]),
      ).toEqual(
        cross
          ? [
              [winter, undefined],
              [summer, undefined],
              [winter, undefined],
              ...(unreachable
                ? [
                    [summer, undefined],
                    [winter, undefined],
                  ]
                : []),
              [winter, initial.id],
            ]
          : [[winter, undefined]],
      );
    expect(
      (await screen.findByRole<HTMLTextAreaElement>("textbox", replyField))
        .value,
    ).toBe(replyDraft);
    if (unread === "denied") {
      await act(async () => releasePage());
      expect(
        await screen.findByText(
          saved
            ? "You don’t have access to this discussion"
            : "This discussion is no longer available.",
        ),
      ).toBeTruthy();
      expect(
        screen.queryByRole("link", { name: "Second occurrence" }),
      ).toBeNull();
      return;
    }
    if (unread === "neighbor") {
      fireEvent.click(
        await screen.findByRole("button", {
          name: "Follow thread",
          pressed: true,
        }),
      );
      await screen.findByRole("button", {
        name: "Follow thread",
        pressed: false,
      });
      fireEvent.click(
        screen.getByRole("button", { name: "Follow thread", pressed: false }),
      );
      await screen.findByRole("button", {
        name: "Follow thread",
        pressed: true,
      });
      expect(
        account.setThreadFollowing.mock.calls.map(([team, post, on]) => [
          team,
          post,
          on,
        ]),
      ).toEqual([
        [winter, { id: inboxRoot.id, rootId: null }, false],
        [winter, { id: inboxRoot.id, rootId: null }, true],
      ]);
    }
    pressBack();
    await waitFor(() =>
      expect(document.activeElement).toBe(
        unread === "empty"
          ? screen.getByRole("tab", { name: /^Unread/, selected: true })
          : large
            ? screen.getByText(rowName(openerIndex)).closest("button")
            : screen.getByRole("button", {
                name: unread ? /Home reading place/ : /Published root/,
              }),
      ),
    );
    expect(
      screen.queryByRole("link", { name: "Second occurrence" }),
    ).toBeNull();
    if (unread) {
      expect(
        screen.queryByRole("button", { name: /Published root/ }),
      ).toBeNull();
      expect(account.markFollowedThreadRead).toHaveBeenCalledOnce();
    } else {
      fireEvent.click(screen.getByRole("button", { name: /Published root/ }));
      expect(
        await screen.findByRole("link", { name: "Second occurrence" }),
      ).toBeTruthy();
      pressBack();
    }
    if (large) {
      const next = openerIndex < pageSize ? pageSize : pageSize * 2;
      const automatic =
        next === pageSize ? [undefined] : [undefined, rowId(pageSize - 1)];
      expect(restoreCursors()).toEqual(automatic);
      expect(screen.queryByText(rowName(next))).toBeNull();
      fireEvent.click(screen.getByRole("button", earlier));
      await screen.findByText(rowName(next));
      expect(restoreCursors()).toEqual([...automatic, rowId(next - 1)]);
    }
    if (isMobile) pressBack();
    fireEvent.click(screen.getByRole("button", { name: /^(# )?Home$/ }));
    await waitFor(() =>
      expect(
        screen
          .getByRole("main")
          .querySelector(`.timeline-scroll [data-post-id="${initial.id}"]`)
          ?.textContent,
      ).toContain(initial.message),
    );
    expect(
      screen.getByRole<HTMLTextAreaElement>("textbox", channelField).value,
    ).toBe(channelDraft);
  },
);

test.each([
  "resolving route",
  "checking post",
  "checking named channel",
] as const)(
  "a manual channel choice cancels a published link still %s",
  async (stage) => {
    const address =
      stage === "checking named channel"
        ? namedHref(reply.id, "winter")
        : href(reply.id);
    const { account, targetInfo } = publishedConversation(
      `[Open reply](${address})`,
    );
    await openSyntheticDesign();
    const link = await screen.findByRole("link", { name: "Open reply" });
    const history = observedReadingHistory();
    let started!: () => void;
    const entered = new Promise<void>((resolve) => {
      started = resolve;
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let signal: AbortSignal | undefined;
    if (stage === "resolving route")
      vi.mocked(getCurrentAccountId).mockImplementationOnce(async () => {
        started();
        await gate;
        return user;
      });
    else if (stage === "checking post")
      account.readPostDestination.mockImplementationOnce(async (id, active) => {
        signal = active;
        started();
        await gate;
        return { ...targetInfo, postId: id };
      });
    else {
      account.resolveConversationIdentifier.mockResolvedValueOnce({
        kind: "channel-name",
        name: "design",
      });
      account.readNamedChannelDestination.mockImplementationOnce(
        async (_team, _channel, active) => {
          signal = active;
          started();
          await gate;
          return namedPostDestination(winter, "winter");
        },
      );
    }
    fireEvent.click(link);
    await entered;
    const designChoice = screen.getByRole("button", { name: /^(# )?Design$/ });
    fireEvent.click(designChoice);
    await waitFor(() =>
      expect(account.selectSidebarChannel).toHaveBeenCalledTimes(2),
    );
    // This choice leaves the original link mounted so DOM removal alone cannot cancel it.
    expect(link.isConnected).toBe(true);
    if (stage !== "resolving route") expect(signal?.aborted).toBe(true);
    await act(async () => release());
    if (stage === "checking named channel")
      expect(account.readPostDestination).not.toHaveBeenCalled();
    expect(account.readPostAnchor).not.toHaveBeenCalled();
    expect(screen.queryByText(reply.message)).toBeNull();
    expect(
      screen.queryByRole("complementary", { name: "Message link" }),
    ).toBeNull();
    expect(history.hasPrevious()).toBe(false);
  },
);

test("returning rechecks a deleted source and account close erases committed origins", async () => {
  const { account, view } = publishedConversation(
    `[Open root](${href(root.id)})`,
  );
  await openSyntheticDesign();
  fireEvent.click(await screen.findByRole("link", { name: "Open root" }));
  await waitForPublishedReceipt(root.id);
  const history = observedReadingHistory();
  expect(history.hasPrevious()).toBe(true);
  const { signal } = new AbortController();
  account.readPostDestination.mockRejectedValueOnce(
    new TypeError("Fixture offline"),
  );
  expect(await history.prepareReturn(signal)).toEqual({
    kind: "failed",
    reason: "network",
  });
  expect(history.hasPrevious()).toBe(true);
  account.readPostAnchor.mockResolvedValueOnce({
    postId: originPost.id,
    channelId: design,
    post: null,
  });
  expect(await history.prepareReturn(signal)).toEqual({ kind: "unavailable" });
  expect(history.hasPrevious()).toBe(false);
  fireEvent.click(await screen.findByRole("link", { name: "Open root" }));
  await waitFor(() => expect(history.hasPrevious()).toBe(true));
  const prepared = await history.prepareReturn(signal);
  expect(prepared.kind).toBe("ready");
  view.unmount();
  if (prepared.kind !== "ready") throw new Error("Expected a live origin");
  expect(prepared.commit()).toBe(false);
  expect(await history.prepareReturn(signal)).toEqual({ kind: "empty" });
});

test.each([
  "outside",
  "refused",
  "cancelled",
  "incoming",
  "another account",
] as const)(
  "a link %s does not add an origin to the active account",
  async (path) => {
    const address =
      path === "outside"
        ? foreign
        : href(root.id, path === "another account" ? nested : base);
    const { account, targetInfo } = publishedConversation(
      `[Open link](${address})`,
    );
    await openSyntheticDesign();
    const link = await screen.findByRole("link", { name: "Open link" });
    const history = observedReadingHistory();
    if (path === "outside") {
      const standard = vi.mocked(invoke).getMockImplementation();
      if (!standard) throw new Error("Missing native fixture");
      vi.mocked(invoke).mockImplementation((cmd, args, options) =>
        cmd === "open_external_post_link"
          ? Promise.resolve()
          : standard(cmd, args, options),
      );
    } else if (path === "refused") {
      account.readPostDestination.mockRejectedValueOnce(
        new ResponseError(new Response(null, { status: 403 })),
      );
    } else if (path === "cancelled") {
      account.readPostDestination.mockResolvedValueOnce({
        ...targetInfo,
        channel: { ...targetInfo.channel, joined: false, kind: "P" },
      });
    }
    if (path === "incoming") act(() => enqueue("1", href(root.id)));
    else fireEvent.click(link);
    if (path === "outside") {
      await waitFor(() =>
        expect(invoke).toHaveBeenCalledWith("open_external_post_link", {
          href: foreign,
        }),
      );
      expect(account.readPostDestination).not.toHaveBeenCalled();
    } else if (path === "refused") {
      fireEvent.click(
        await within(await screen.findByRole("dialog")).findByRole("button", {
          name: "OK",
        }),
      );
      expect(document.activeElement).toBe(link);
    } else if (path === "cancelled") {
      fireEvent.click(
        await within(await screen.findByRole("dialog")).findByRole("button", {
          name: "Cancel",
        }),
      );
      await waitFor(() => expect(document.activeElement).toBe(link));
      expect(account.changeOwnMembership).not.toHaveBeenCalled();
    } else {
      await waitForPublishedReceipt(root.id);
      if (path === "incoming")
        expect(acks).toEqual([{ id: "1", row: root.id, thread: false }]);
      else
        expect(openAccountRestConnection).toHaveBeenLastCalledWith(
          nested,
          otherUser,
        );
    }
    expect(history.hasPrevious()).toBe(false);
    expect(observedReadingHistory().hasPrevious()).toBe(false);
  },
);

test("published reading retains the cross-team Saved return for a restored reply", async () => {
  const { account } = boot({ cross: true });
  const continuation = { ...reply, message: `[Open root](${href(root.id)})` };
  const anchor = account.readPostAnchor.getMockImplementation();
  if (!anchor) throw new Error("Missing anchor fixture");
  account.readPostAnchor.mockImplementation(async (id, signal) =>
    id === reply.id
      ? { postId: id, channelId: design, rootId: root.id, post: continuation }
      : anchor(id, signal),
  );
  account.readThreadPage.mockResolvedValue({
    kind: "page",
    root: { ...root, messageSource: undefined, rootId: "", deleteAt: 0 },
    replies: [{ ...continuation, messageSource: undefined, deleteAt: 0 }],
    next: null,
  });
  fireEvent.click(
    await screen.findByRole("button", { name: "Saved messages" }),
  );
  fireEvent.click(
    await within(await savedPanel()).findByRole("button", {
      name: /Saved reply preview/,
    }),
  );
  const link = await screen.findByRole("link", { name: "Open root" });
  await savedReturn();
  fireEvent.click(link);
  await waitForPublishedReceipt(root.id);
  const returned = await observedReadingHistory().prepareReturn(
    new AbortController().signal,
  );
  expect(returned.kind).toBe("ready");
  if (returned.kind !== "ready")
    throw new Error("Missing collection reading origin");
  expect(returned.origin.collection).toMatchObject({
    kind: "saved-team",
    postId: reply.id,
    source: { teamId: winter, channelId: home },
  });
  expect(returned.origin.rootId).toBe(root.id);
  expect(account.readSavedPosts).toHaveBeenCalledTimes(1);
});

test.each([
  "source",
  "root",
  "native account",
  "closed window",
  "network",
  "403",
] as const)(
  "a prepared return handles %s changing while its anchor is read",
  async (change) => {
    const { account, view } = publishedConversation(
      `[Open reply](${href(reply.id)})`,
    );
    await openSyntheticDesign();
    fireEvent.click(await screen.findByRole("link", { name: "Open reply" }));
    await waitForPublishedReceipt(reply.id);
    fireEvent.click(
      await screen.findByRole("link", { name: "Continue to the root" }),
    );
    await waitForPublishedReceipt(root.id);
    const history = observedReadingHistory();
    const readAnchor = account.readPostAnchor.getMockImplementation();
    if (!readAnchor) throw new Error("Missing anchor fixture");
    const heldId = change === "source" ? reply.id : root.id;
    let started!: (signal: AbortSignal | undefined) => void;
    const entered = new Promise<AbortSignal | undefined>((resolve) => {
      started = resolve;
    });
    let rejectRead!: (cause: unknown) => void;
    const held = new Promise<
      Awaited<ReturnType<typeof account.readPostAnchor>>
    >((_resolve, reject) => {
      rejectRead = reject;
    });
    account.readPostAnchor.mockImplementation(async (id, signal) => {
      if (id !== heldId) return readAnchor(id, signal);
      started(signal);
      return held;
    });
    const { signal } = new AbortController();
    const pending = history.prepareReturn(signal);
    const active = await entered;
    expect(active?.aborted).toBe(false);
    if (change === "closed window") {
      view.unmount();
      expect(active?.aborted).toBe(true);
    }
    const errors = {
      source: new PostObservationSuperseded(),
      root: new PostObservationSuperseded(),
      "native account": new FetchError(
        new TypeError("closed", { cause: "unknown_connection" }),
      ),
      "closed window": "cancelled",
      network: new FetchError(new TypeError("Connection lost")),
      "403": new ResponseError(new Response(null, { status: 403 })),
    };
    rejectRead(errors[change]);
    expect(await pending).toEqual(
      change === "network"
        ? { kind: "failed", reason: "network" }
        : change === "source" || change === "root"
          ? { kind: "superseded" }
          : { kind: change === "403" ? "unavailable" : "cancelled" },
    );
    account.readPostAnchor.mockImplementation(readAnchor);
    if (change === "closed window") {
      expect(await history.prepareReturn(signal)).toEqual({ kind: "empty" });
      return;
    }
    const available = await history.prepareReturn(signal);
    if (available.kind !== "ready")
      throw new Error("A previously confirmed origin was lost");
    expect(available.origin.postId).toBe(
      change === "403" ? originPost.id : reply.id,
    );
    expect(available.commit()).toBe(true);
  },
);

async function openLinkedDiscussion(
  loaded = true,
  variant?: "mention" | "switch" | { failAfter: Promise<void> },
) {
  const { account } = boot();
  const source = {
    ...reply,
    id: "v".repeat(26),
    createAt: 450,
    updateAt: 450,
    message: `[Earlier](${href(reply.id)}) [Self](${href("v".repeat(26))})`,
  };
  const earlier = {
    ...reply,
    message: `[Root](${href(root.id)}) [Last](${href(source.id)})`,
  };
  const rows = [earlier, source];
  const mark = {
    id: root.id,
    lastReplyAt: 450,
    lastViewedAt: 450,
    unreadReplies: 0,
    unreadMentions: variant === "mention" ? 1 : 0,
  };
  const item = {
    ...mark,
    post: root,
    participantIds: [],
    replyCount: 2,
    isUrgent: false,
  };
  const next = { ...root, id: "b".repeat(26), message: "Another discussion" };
  account.readFollowedThreads.mockResolvedValue({
    items:
      variant === "switch"
        ? [item, { ...item, id: next.id, post: next }]
        : [item],
    nextBefore: null,
  });
  if (variant === "mention") {
    source.userId = otherUser;
    account.readFollowedThreadState.mockResolvedValue({
      ...mark,
      following: true,
    });
    account.markFollowedThreadRead.mockImplementation(
      async (_team, _id, at, signal, sent, check) => {
        const observed = signal && (await check?.(signal, false));
        if (observed) return observed;
        const timestamp = typeof at === "function" ? at() : at;
        sent?.();
        return {
          ...mark,
          lastViewedAt: timestamp ?? Date.now(),
          unreadMentions: 0,
        };
      },
    );
  }
  account.readThreadPage.mockResolvedValue({
    kind: "page",
    root: {
      ...root,
      rootId: "",
      messageSource: undefined,
      deleteAt: 0,
      isFollowing: true,
    },
    replies: (loaded ? rows : [source]).map((row) => ({
      ...row,
      messageSource: undefined,
      deleteAt: 0,
    })),
    next: null,
  });
  if (typeof variant === "object") {
    account.readThreadWindow.mockResolvedValue({
      kind: "ready",
      root,
      replies: rows,
      up: { kind: "end" },
      down: { kind: "end" },
    });
    account.readThreadPage.mockImplementationOnce(async () => {
      await variant.failAfter;
      throw new Error("Network");
    });
  }
  account.readPostAnchor.mockImplementation(async (postId) => {
    const post = rows.find((row) => row.id === postId) ?? root;
    return { postId, channelId: design, rootId: post.rootId, post };
  });
  fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
  const row = await screen.findByRole("button", { name: /Published root/ });
  fireEvent.click(row);
  const link = await screen.findByRole("link", { name: "Earlier" });
  const field = await screen.findByRole("textbox", {
    name: "Reply in thread…",
  });
  fireEvent.change(field, { target: { value: "A draft" } });
  account.readPostAnchor.mockClear();
  return { account, field, link, row, earlier, source };
}
test("links to a reply and root keep the selected discussion and its editor mounted", async () => {
  const { account, field, link, row } = await openLinkedDiscussion();
  const reads = account.readThreadPage.mock.calls.length;
  fireEvent.click(link);
  await waitForPublishedReceipt(reply.id);
  expect(row.getAttribute("aria-current")).toBe("true");
  expect(row.closest("[hidden]")).toBeNull();
  expect(document.activeElement?.closest(".thread-feed")).toBe(
    link.closest(".thread-feed"),
  );
  expect(document.activeElement?.hasAttribute("data-post-arrival")).toBe(true);
  await readingBack();
  const toRoot = screen.getByRole("link", { name: "Root" });
  fireEvent.click(toRoot);
  await waitForPublishedReceipt(root.id);
  expect(account.readThreadPage.mock.calls.length).toBe(reads);
  expect(account.readPostAnchor).not.toHaveBeenCalled();
  expect(screen.getByRole("textbox", { name: "Reply in thread…" })).toBe(field);
  expect((field as HTMLTextAreaElement).value).toBe("A draft");
  fireEvent.click(await readingBack());
  await waitFor(() => expect(document.activeElement).toBe(toRoot));
  fireEvent.click(await readingBack());
  await waitFor(() => expect(document.activeElement).toBe(link));
  expect(account.readThreadPage.mock.calls.length).toBe(reads);
  expect(account.readPostAnchor).not.toHaveBeenCalled();
  expect(toRoot.closest("article")?.hasAttribute("data-post-arrival")).toBe(
    false,
  );
});

test.each(["deleted", "superseded"])(
  "an unconfirmed link cannot finish after its target is %s",
  async (change) => {
    const { account, field, link, earlier } = await openLinkedDiscussion();
    const toRoot = screen.getByRole("link", { name: "Root" });
    const pane = link.closest<HTMLElement>(".thread-feed");
    const target = toRoot.closest("article");
    if (!pane || !target) throw Error("Missing mounted thread");
    Object.defineProperties(pane, {
      clientHeight: { value: 300 },
      scrollHeight: { value: 700 },
    });
    pane.getBoundingClientRect = () => new DOMRect(0, 0, 400, 300);
    target.getBoundingClientRect = () =>
      new DOMRect(0, 310 - pane.scrollTop, 400, 40);
    pane.scrollTop = 90;
    const held = deferred();
    vi.useFakeTimers({
      toFake: ["requestAnimationFrame", "cancelAnimationFrame"],
    });
    try {
      await act(async () => fireEvent.click(link));
      expect(document.activeElement).toBe(target);
      expect(observedReadingHistory().hasPrevious()).toBe(false);
      if (change === "deleted") {
        await act(async () =>
          account.notifyChannelHistoryChanged(design, undefined, [
            { kind: "remove", channelId: design, id: earlier.id },
          ]),
        );
        expect(toRoot.isConnected).toBe(false);
      } else {
        vi.mocked(getCurrentAccountId).mockImplementationOnce(async () => {
          await held.promise;
          return user;
        });
        await act(async () => fireEvent.click(toRoot));
      }
      await act(async () => vi.advanceTimersToNextFrame());
      expect(observedReadingHistory().hasPrevious()).toBe(false);
      expect(field.isConnected).toBe(true);
      if (change === "deleted") {
        expect(screen.getByText("This message is unavailable.")).toBeTruthy();
        expect(document.activeElement).toBe(link);
      } else expect(pane.scrollTop).toBe(90);
    } finally {
      vi.useRealTimers();
      await act(async () => held.resolve());
    }
    if (change === "superseded") await waitForPublishedReceipt(root.id);
  },
);

test("return notices a deleted source before the focus frame", async () => {
  const { account, field, link, source } = await openLinkedDiscussion();
  fireEvent.click(link);
  await waitForPublishedReceipt(reply.id);
  const back = await readingBack();
  vi.useFakeTimers({
    toFake: ["requestAnimationFrame", "cancelAnimationFrame"],
  });
  try {
    await act(async () => fireEvent.click(back));
    expect(link.isConnected).toBe(true);
    await act(async () =>
      account.notifyChannelHistoryChanged(design, undefined, [
        { kind: "remove", channelId: design, id: source.id },
      ]),
    );
    expect(link.isConnected).toBe(false);
    await act(async () => vi.advanceTimersToNextFrame());
  } finally {
    vi.useRealTimers();
  }
  expect(document.activeElement).toBe(screen.getByText("Message unavailable"));
  expect(field.isConnected).toBe(true);
  expect(observedReadingHistory().hasPrevious()).toBe(false);
});

test("a link to its own post highlights it without a return step", async () => {
  const { link } = await openLinkedDiscussion();
  const self = screen.getByRole("link", { name: "Self" });
  fireEvent.click(self);
  await waitFor(() =>
    expect(link.closest("article")?.hasAttribute("data-post-arrival")).toBe(
      true,
    ),
  );
  expect(observedReadingHistory().hasPrevious()).toBe(false);
});

test.each([false, true])(
  "a link to an older reply keeps the source visible until its saved window is ready (superseded %s)",
  async (superseded) => {
    const { account, field, link, earlier, source } =
      await openLinkedDiscussion(false);
    const old = account.readThreadWindow.getMockImplementation();
    const { promise, resolve } = deferred();
    let waiting = false;
    account.readThreadWindow.mockImplementation(async (query, options) => {
      if (
        query.position.kind === "around" &&
        query.position.postId === earlier.id
      ) {
        waiting = true;
        await promise;
        return {
          kind: "ready",
          root,
          replies: [earlier, source],
          up: { kind: "end" },
          down: { kind: "end" },
        };
      }
      if (!old) throw Error("Missing history fixture");
      return old(query, options);
    });
    const count = account.readThreadPage.mock.calls.length;
    fireEvent.click(link);
    await waitFor(() => expect(waiting).toBe(true));
    expect(link.isConnected).toBe(true);
    expect(observedReadingHistory().hasPrevious()).toBe(false);
    expect(screen.queryByRole("link", { name: "Root" })).toBeNull();
    if (superseded) {
      fireEvent.click(screen.getByRole("link", { name: "Self" }));
      await waitFor(() =>
        expect(link.closest("article")?.hasAttribute("data-post-arrival")).toBe(
          true,
        ),
      );
      await act(async () => resolve());
      expect(screen.queryByRole("link", { name: "Root" })).toBeNull();
      expect(observedReadingHistory().hasPrevious()).toBe(false);
    } else {
      resolve();
      await waitForPublishedReceipt(earlier.id);
    }
    expect(account.readThreadPage.mock.calls.length).toBe(count);
    expect(screen.getByRole("textbox", { name: "Reply in thread…" })).toBe(
      field,
    );
    expect(account.markFollowedThreadRead).not.toHaveBeenCalled();
  },
);

async function centeredDiscussion(failAfter?: Promise<void>) {
  const sizes = new Map<Element, ResizeObserverCallback[]>();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private callback: ResizeObserverCallback) {}
      observe(node: Element) {
        sizes.set(node, [...(sizes.get(node) ?? []), this.callback]);
      }
      unobserve() {}
      disconnect() {}
    },
  );
  const { link } = await openLinkedDiscussion(
    true,
    failAfter ? { failAfter } : undefined,
  );
  const pane = link.closest<HTMLElement>(".thread-feed");
  const frame = pane?.closest(".timeline-frame");
  const target = screen.getByRole("link", { name: "Root" }).closest("article");
  if (!pane || !target || !frame) throw Error("Missing mounted thread");
  const scale = 1.25;
  for (const day of pane.querySelectorAll(".timeline-day"))
    day.getBoundingClientRect = () => new DOMRect(0, 0, 400, 24);
  let height = 360;
  const inset = () =>
    pane.closest(".channels-thread")?.querySelector("[data-reading-inset]")
      ? 48
      : 0;
  Object.defineProperty(frame, "currentCSSZoom", { value: scale });
  frame.getBoundingClientRect = () =>
    new DOMRect(0, inset() * scale, 320 * scale, (height - inset()) * scale);
  Object.defineProperties(pane, {
    clientHeight: { get: () => height },
    scrollHeight: { value: 1000 },
    currentCSSZoom: { value: scale },
  });
  pane.getBoundingClientRect = () =>
    new DOMRect(0, inset() * scale, 400, (height - inset()) * scale);
  target.getBoundingClientRect = () =>
    new DOMRect(0, (600 + inset() - pane.scrollTop) * scale, 400, 40 * scale);
  const resize = (h: number) => {
    height = h;
    act(() => {
      for (const observer of sizes.get(frame) ?? [])
        observer(
          [
            {
              target: frame,
              contentRect: new DOMRect(0, 0, 320, height - inset()),
            } as ResizeObserverEntry,
          ],
          {} as ResizeObserver,
        );
    });
  };
  fireEvent.click(link);
  await waitForPublishedReceipt(reply.id);
  expect(pane.scrollTop).toBeCloseTo(440);
  return { pane, resize, target };
}

test("a failed saved check does not recenter a focused permalink on either layout pass", async () => {
  const gate = deferred();
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(
    function (this: HTMLElement) {
      return this.matches("[data-reading-inset]") ? 48 : 0;
    },
  );
  vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(
    function (this: HTMLElement) {
      return this.matches(".thread-heading h2") ? 300 : 0;
    },
  );
  const { resize, target } = await centeredDiscussion(gate.promise);
  resize(320);
  const before = target.getBoundingClientRect().top;
  await act(async () => gate.resolve());
  expect(document.querySelector("[data-reading-inset]")).toBeTruthy();
  expect(document.activeElement).toBe(target);
  expect(target.getBoundingClientRect().top).toBeCloseTo(before);
  resize(320);
  expect(target.getBoundingClientRect().top).toBeCloseTo(before);
});

test("the return bar keeps the linked reply centered at 125% until manual scrolling", async () => {
  const { pane, resize } = await centeredDiscussion();
  resize(320);
  expect(pane.scrollTop).toBeCloseTo(460);
  fireEvent.wheel(pane, { deltaY: -40 });
  pane.scrollTop = 420;
  fireEvent.scroll(pane);
  resize(300);
  expect(pane.scrollTop).toBeCloseTo(420);
});

test.each(["denied", "retry", "deleted", "restricted", "other deletion"])(
  "a missing linked reply distinguishes a confirmed denial from a temporary failure (%s)",
  async (mode) => {
    const { account, field, link, earlier } = await openLinkedDiscussion(false);
    const started = deferred();
    const held = deferred();
    const old = account.readThreadWindow.getMockImplementation();
    account.readThreadWindow.mockImplementation(async (query, options) => {
      if (
        query.position.kind === "around" &&
        query.position.postId === earlier.id
      ) {
        if (mode === "retry") throw new Error("storage");
        if (mode === "denied") return { kind: "unavailable", reason: "reply" };
        started.resolve();
        await held.promise;
        if (mode === "deleted") return { kind: "unavailable", reason: "reply" };
        return {
          kind: "ready",
          root,
          replies: [earlier],
          up: { kind: "end" },
          down: { kind: "end" },
        };
      }
      if (!old) throw Error("Missing history fixture");
      return old(query, options);
    });
    fireEvent.click(link);
    if (mode !== "retry" && mode !== "denied") {
      await started.promise;
      await act(async () => {
        if (mode === "restricted")
          account.notifyChannelHistoryChanged(
            design,
            undefined,
            [],
            undefined,
            undefined,
            [{ kind: "body", postId: earlier.id }],
          );
        else
          account.notifyChannelHistoryChanged(design, undefined, [
            {
              kind: "remove",
              channelId: design,
              id: mode === "deleted" ? earlier.id : "x".repeat(26),
            },
          ]);
        held.resolve();
      });
    }
    if (mode === "other deletion") {
      await waitForPublishedReceipt(earlier.id);
      expect(
        account.readPostDestination.mock.calls.some(
          ([id]) => id === earlier.id,
        ),
      ).toBe(true);
      expect(account.readPostAnchor).toHaveBeenCalledOnce();
      expect(field.isConnected).toBe(true);
      return;
    }
    if (mode === "retry")
      await screen.findByRole("button", { name: "Try again" });
    else {
      await screen.findByText("This message is unavailable.");
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    }
    expect(observedReadingHistory().hasPrevious()).toBe(false);
    expect(field.isConnected).toBe(true);
    expect(link.isConnected).toBe(true);
  },
);

test("jumping to latest cancels a pending link to an earlier reply", async () => {
  const { account, link, earlier } = await openLinkedDiscussion(false);
  const feed = screen.getByRole("region", { name: "Replies" });
  Object.defineProperties(feed, {
    clientHeight: { value: 300 },
    scrollHeight: { value: 800 },
  });
  feed.scrollTop = 180;
  fireEvent.scroll(feed);
  const jump = await screen.findByRole("button", {
    name: "Jump to latest reply",
  });
  const old = account.readThreadWindow.getMockImplementation();
  const held = deferred();
  let pending: AbortSignal | undefined;
  account.readThreadWindow.mockImplementation(async (query, options) => {
    if (
      query.position.kind === "around" &&
      query.position.postId === earlier.id
    ) {
      pending = options?.signal;
      await held.promise;
      return {
        kind: "ready",
        root,
        replies: [earlier],
        up: { kind: "end" },
        down: { kind: "end" },
      };
    }
    if (!old) throw Error("Missing history fixture");
    return old(query, options);
  });
  fireEvent.click(link);
  await waitFor(() => expect(pending).toBeDefined());
  fireEvent.click(jump);
  await act(async () => held.resolve());
  expect(pending?.aborted).toBe(true);
  expect(link.isConnected).toBe(true);
  expect(observedReadingHistory().hasPrevious()).toBe(false);
  expect(screen.queryByRole("link", { name: "Root" })).toBeNull();
});

test("return to an unloaded source uses the same discussion and its saved window", async () => {
  const { account, field, link, earlier, source } =
    await openLinkedDiscussion(false);
  const old = account.readThreadWindow.getMockImplementation();
  const around: string[] = [];
  const held = deferred();
  const canceled = vi.fn();
  account.readThreadWindow.mockImplementation(async (query, options) => {
    if (query.position.kind === "around") {
      const id = query.position.postId;
      around.push(id);
      if (id === source.id) {
        options?.signal?.addEventListener("abort", canceled, { once: true });
        await held.promise;
      }
      return {
        kind: "ready",
        root,
        replies: [id === earlier.id ? earlier : source],
        up: { kind: "end" },
        down: { kind: "end" },
      };
    }
    if (!old) throw Error("Missing history fixture");
    return old(query, options);
  });
  const reads = account.readThreadPage.mock.calls.length;
  fireEvent.click(link);
  await waitForPublishedReceipt(earlier.id);
  expect(link.isConnected).toBe(false);
  const back = await readingBack();
  const goBack = () => (isMobile ? pressBack() : fireEvent.click(back));
  goBack();
  await waitFor(() => expect(around).toEqual([earlier.id, source.id]));
  goBack();
  expect(canceled).not.toHaveBeenCalled();
  await act(async () => held.resolve());
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("link", { name: "Earlier" }),
    ),
  );
  expect(around).toEqual([earlier.id, source.id]);
  expect(account.readThreadPage.mock.calls.length).toBe(reads);
  expect(field.isConnected).toBe(true);
  expect(observedReadingHistory().hasPrevious()).toBe(false);
});

test.each(["saved start", "remote start", "latest", "return"])(
  "a root link takes over the current discussion (%s)",
  async (scenario) => {
    const { account, field, link, earlier, source } =
      await openLinkedDiscussion(false);
    const hidden = scenario.endsWith("start");
    const old = account.readThreadWindow.getMockImplementation();
    const held = deferred();
    const canceled = vi.fn();
    const started = deferred();
    function hold(signal?: AbortSignal) {
      signal?.addEventListener("abort", canceled, { once: true });
      started.resolve();
      return held.promise;
    }
    let startReads = 0;
    const cursor = { id: earlier.id, createAt: earlier.createAt };
    account.readThreadWindow.mockImplementation(async (query, options) => {
      if (query.position.kind === "around") {
        if (query.position.postId === source.id) {
          await hold(options?.signal);
          return {
            kind: "ready",
            root,
            replies: [source],
            up: { kind: "end" },
            down: { kind: "end" },
          };
        }
        return {
          kind: "ready",
          root,
          replies: [earlier],
          up: hidden ? { kind: "local", cursor } : { kind: "end" },
          down: { kind: "remote", cursor },
        };
      }
      if (
        query.position.kind === "unread" &&
        query.position.lastViewedAt === 0
      ) {
        startReads++;
        if (scenario === "remote start" && startReads === 1)
          return { kind: "missing" };
        return {
          kind: "ready",
          root,
          replies: [earlier],
          up: { kind: "end" },
          down: { kind: "remote", cursor },
        };
      }
      if (!old) throw Error("Missing history fixture");
      return old(query, options);
    });
    fireEvent.click(link);
    await waitForPublishedReceipt(earlier.id);
    const toRoot = await screen.findByRole("link", { name: "Root" });
    const feed = toRoot.closest(".thread-feed");
    expect(Boolean(feed?.querySelector(".thread-root article"))).toBe(!hidden);
    const reads = account.readThreadPage.mock.calls.length;
    if (scenario === "latest") {
      const read = account.readThreadPage.getMockImplementation();
      account.readThreadPage.mockImplementationOnce(async (query, signal) => {
        await hold(signal);
        if (!read) throw Error("Missing page fixture");
        return read(query, signal);
      });
      fireEvent.click(
        await screen.findByRole("button", { name: "Jump to latest reply" }),
      );
    } else if (scenario === "return") fireEvent.click(await readingBack());
    if (!hidden) await started.promise;
    fireEvent.click(toRoot);
    await waitFor(() =>
      expect(document.activeElement?.getAttribute("data-post-id")).toBe(
        root.id,
      ),
    );
    await waitForPublishedReceipt(root.id);
    if (!hidden) {
      expect(canceled).toHaveBeenCalledTimes(1);
      await act(async () => held.resolve());
      expect(document.activeElement?.getAttribute("data-post-id")).toBe(
        root.id,
      );
      expect(toRoot.isConnected).toBe(true);
    } else {
      const remote = scenario === "remote start";
      expect(startReads).toBe(remote ? 2 : 1);
      expect(account.readThreadPage.mock.calls.length).toBe(
        reads + Number(remote),
      );
      if (remote)
        expect(account.readThreadPage.mock.calls.at(-1)?.[0]).toMatchObject({
          direction: "down",
          rootId: root.id,
        });
    }
    expect(field.isConnected).toBe(true);
    expect(observedReadingHistory().getSnapshot()?.postId).toBe(earlier.id);
  },
);

test("a repeated click during account lookup still follows the link once", async () => {
  const { link } = await openLinkedDiscussion();
  const entered = deferred(),
    held = deferred();
  vi.mocked(getCurrentAccountId).mockImplementationOnce(async () => {
    entered.resolve();
    await held.promise;
    return user;
  });
  fireEvent.click(link);
  await entered.promise;
  fireEvent.click(link);
  await act(async () => held.resolve());
  await waitForPublishedReceipt(reply.id);
  fireEvent.click(await readingBack());
  await waitFor(() => expect(document.activeElement).toBe(link));
  expect(observedReadingHistory().hasPrevious()).toBe(false);
});

test.each(["row", "link", "back"])(
  "canceling a pending discussion change with a %s preserves the current return",
  async (action) => {
    const { account, link, row, field } = await openLinkedDiscussion(
      true,
      "switch",
    );
    if (action !== "link") {
      fireEvent.click(link);
      await waitForPublishedReceipt(reply.id);
    }
    const held = deferred();
    let pending: AbortSignal | undefined;
    account.readThreadWindow.mockImplementationOnce(async (_query, options) => {
      pending = options?.signal;
      await held.promise;
      return { kind: "missing" };
    });
    fireEvent.click(screen.getByRole("button", { name: /Another discussion/ }));
    await waitFor(() => expect(pending).toBeDefined());
    if (action === "link") {
      fireEvent.click(link);
      await waitForPublishedReceipt(reply.id);
    } else if (action === "back") {
      fireEvent.click(await readingBack());
      await waitFor(() => expect(document.activeElement).toBe(link));
    } else fireEvent.click(row);
    await act(async () => held.resolve());
    expect(pending?.aborted).toBe(true);
    expect(field.isConnected).toBe(true);
    if (action === "back") {
      expect(observedReadingHistory().hasPrevious()).toBe(false);
      return;
    }
    expect(observedReadingHistory().hasPrevious()).toBe(true);
    fireEvent.click(await readingBack());
    await waitFor(() => expect(document.activeElement).toBe(link));
  },
);

test("a link to the last reply leaves its mention unread until the reader scrolls", async () => {
  const trackers = vi.spyOn(unreadModule, "createLiveUnread");
  const { account, source, row, link } = await openLinkedDiscussion(
    true,
    "mention",
  );
  const feed = screen.getByRole("region", { name: "Replies" });
  const target = link.closest("article");
  if (!target) throw Error("Missing last reply");
  Object.defineProperties(feed, {
    clientHeight: { value: 300 },
    scrollHeight: { value: 700 },
  });
  feed.getBoundingClientRect = () => new DOMRect(0, 0, 400, 300);
  target.getBoundingClientRect = () =>
    new DOMRect(0, 550 - feed.scrollTop, 400, 40);
  feed.scrollTop = 150;
  const index = trackers.mock.calls.map(([id]) => id).lastIndexOf(root.id);
  const unread = trackers.mock.results[index].value;
  act(() =>
    unread.record(
      { kind: "recovered-page" },
      [source],
      [reply],
      user,
      "away",
      true,
    ),
  );
  fireEvent.scroll(feed);
  expect(unread.getSnapshot().fresh.has(source.id)).toBe(true);
  expect(row.querySelector(".inbox-mention-count")?.textContent).toBe("1");
  expect(account.markFollowedThreadRead).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("link", { name: "Last" }));
  await waitForPublishedReceipt(source.id);
  expect(feed.scrollTop).toBe(400);
  await act(async () => fireEvent.scroll(feed));
  expect(account.markFollowedThreadRead).not.toHaveBeenCalled();
  expect(unread.getSnapshot().fresh.has(source.id)).toBe(true);
  feed.scrollTop = 180;
  fireEvent.scroll(feed);
  feed.scrollTop = 400;
  fireEvent.scroll(feed);
  await waitFor(() =>
    expect(account.markFollowedThreadRead).toHaveBeenCalledOnce(),
  );
  expect(unread.getSnapshot().fresh.has(source.id)).toBe(false);
  await expect(
    account.markFollowedThreadRead.mock.results[0].value,
  ).resolves.toMatchObject({ lastViewedAt: 451 });
});

test.each(["link", "back"])(
  "a saved window replacement by %s preserves an unread end mention",
  async (action) => {
    const { account, source, earlier, link, row } = await openLinkedDiscussion(
      false,
      "mention",
    );
    const old = account.readThreadWindow.getMockImplementation();
    account.readThreadWindow.mockImplementation(async (query, options) => {
      if (query.position.kind === "around") {
        const first = query.position.postId === earlier.id;
        return {
          kind: "ready",
          root,
          replies: [first ? earlier : source],
          up: { kind: "end" },
          down: { kind: "end" },
        };
      }
      if (!old) throw Error("Missing history fixture");
      return old(query, options);
    });
    fireEvent.click(link);
    await waitForPublishedReceipt(earlier.id);
    const feed = screen.getByRole("region", { name: "Replies" });
    let height = 300;
    Object.defineProperties(feed, {
      clientHeight: { value: 300 },
      scrollHeight: { get: () => height },
      scrollTop: {
        get: () => top,
        set: (n) => {
          top = Math.min(Math.max(0, n), height - 300);
        },
      },
    });
    let top = 0;
    feed.getBoundingClientRect = () => new DOMRect(0, 0, 400, 300);
    expect(link.isConnected).toBe(false);
    expect(account.markFollowedThreadRead).not.toHaveBeenCalled();
    if (action === "link") {
      fireEvent.click(screen.getByRole("link", { name: "Last" }));
      await waitForPublishedReceipt(source.id);
    } else {
      fireEvent.click(await readingBack());
      await waitFor(() =>
        expect(document.activeElement).toBe(
          screen.getByRole("link", { name: "Earlier" }),
        ),
      );
    }
    expect(row.querySelector(".inbox-mention-count")?.textContent).toBe("1");
    expect(account.markFollowedThreadRead).not.toHaveBeenCalled();
    height = 700;
    feed.scrollTop = 160;
    fireEvent.scroll(feed);
    feed.scrollTop = 400;
    fireEvent.scroll(feed);
    await waitFor(() =>
      expect(account.markFollowedThreadRead).toHaveBeenCalledOnce(),
    );
  },
);

test("a failed mark lookup leaves the saved permalink history retry available", async () => {
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(850);
  const { account } = publishedConversation(`[Saved reply](${href(reply.id)})`);
  const mark = deferred();
  account.readFollowedThreadState.mockImplementationOnce(async () => {
    await mark.promise;
    throw new Error("network");
  });
  account.readThreadWindow.mockResolvedValue({
    kind: "ready",
    root,
    replies: [reply],
    up: { kind: "end" },
    down: { kind: "end" },
  });
  account.readThreadPage.mockRejectedValueOnce(new Error("network"));
  await openSyntheticDesign();
  fireEvent.click(await screen.findByRole("link", { name: "Saved reply" }));
  const pane = await screen.findByRole("complementary", { name: "Thread" });
  const thread = within(pane);
  const retry = await thread.findByRole("button", { name: "Try again" });
  expect(account.readFollowedThreadState).toHaveBeenCalledTimes(1);
  await act(async () => mark.resolve());
  expect(thread.queryByRole("button", { name: "Try again" })).toBe(retry);
  fireEvent.click(retry);
  await thread.findByText("Messages updated");
  expect(account.readThreadPage).toHaveBeenCalledTimes(2);
  expect(account.markFollowedThreadRead).not.toHaveBeenCalled();
});

function changeNetwork(online: boolean) {
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(online);
  act(() => window.dispatchEvent(new Event(online ? "online" : "offline")));
}

// The two replies belong to disjoint saved intervals of the same discussion.
async function openSavedIntervals(
  mode?: string,
  pause?: {
    started: ReturnType<typeof deferred>;
    held: ReturnType<typeof deferred>;
  },
) {
  const discussion = await openLinkedDiscussion(false);
  const { account, earlier, source } = discussion;
  const old = account.readThreadWindow.getMockImplementation();
  const around: string[] = [];
  account.readThreadWindow.mockImplementation(async (query, options) => {
    if (query.position.kind !== "around") {
      if (!old) throw Error("Missing history fixture");
      return old(query, options);
    }
    const id = query.position.postId;
    const returning = id === source.id;
    const first = !around.includes(id);
    around.push(id);
    if (!returning && first) {
      if (mode === "refused root")
        return { kind: "unavailable", reason: "root" };
      if (mode === "forward miss") {
        pause?.started.resolve();
        await pause?.held.promise;
        return { kind: "missing" };
      }
    }
    if (returning && first && pause) {
      pause.started.resolve();
      await pause.held.promise;
      if (
        mode === "miss" ||
        mode === "offline miss" ||
        mode === "disconnect on miss" ||
        mode === "reconnect on miss"
      )
        return { kind: "missing" };
      if (mode === "interrupted")
        return { kind: "unavailable", reason: "deleted" };
      if (mode === "root" || mode === "deleted" || mode === "channel")
        return { kind: "unavailable", reason: mode };
      if (mode === "denied") return { kind: "unavailable", reason: "reply" };
    }
    const current =
      mode === "edited"
        ? {
            ...source,
            message: "Edited source without the link",
            updateAt: 500,
          }
        : source;
    return {
      kind: "ready",
      root,
      replies: [returning ? current : earlier],
      up: { kind: "end" },
      down: { kind: "end" },
    };
  });
  account.readPostAnchor.mockClear();
  account.readPostDestination.mockClear();
  return { ...discussion, around };
}

test.each(["online", "reconnect", "disconnect"] as const)(
  "a missing interval checks current connectivity before routing (%s)",
  async (mode) => {
    const started = deferred();
    const held = deferred();
    const { account, link, earlier, around } = await openSavedIntervals(
      "forward miss",
      { started, held },
    );
    if (mode === "reconnect") changeNetwork(false);
    fireEvent.click(link);
    await started.promise;
    if (mode !== "online") changeNetwork(mode === "reconnect");
    await act(async () => held.resolve());
    if (mode === "disconnect") {
      expect(account.readPostDestination).not.toHaveBeenCalled();
      expect(account.readPostAnchor).not.toHaveBeenCalled();
      expect(observedReadingHistory().hasPrevious()).toBe(false);
      expect(link.isConnected).toBe(true);
      return;
    }
    await waitForPublishedReceipt(earlier.id);
    expect(account.readPostDestination).toHaveBeenCalledTimes(1);
    expect(account.readPostAnchor).toHaveBeenCalledTimes(1);
    expect(around).toEqual([earlier.id, earlier.id]);
  },
);

test("a refused root stays hidden while the destination is rechecked", async () => {
  const { account, link, field, earlier } =
    await openSavedIntervals("refused root");
  const started = deferred();
  const held = deferred();
  account.readPostAnchor.mockImplementation(async () => {
    started.resolve();
    await held.promise;
    throw new ResponseError(new Response(null, { status: 403 }));
  });
  fireEvent.click(link);
  await started.promise;
  expect(link.isConnected).toBe(false);
  expect(field.isConnected).toBe(false);
  expect(screen.queryByText(root.message)).toBeNull();
  await act(async () => held.resolve());
  await screen.findByText("The server refused access.");
  expect(account.readPostAnchor.mock.calls[0]?.[0]).toBe(earlier.id);
  expect(screen.queryByRole("link", { name: "Root" })).toBeNull();
});

test.each([false, true])(
  "a signed reply opens after the original reader refused its root (restored during lookup %s)",
  async (restored) => {
    const { account, link, earlier, around } =
      await openSavedIntervals("refused root");
    account.readChannelWindow.mockResolvedValue({
      posts: [root],
      newer: { kind: "end" },
      older: { kind: "end" },
      firstInaccessiblePostTime: 0,
    });
    account.readThreadPage.mockResolvedValue({
      kind: "page",
      root: {
        ...root,
        rootId: "",
        messageSource: undefined,
        deleteAt: 0,
        isFollowing: true,
      },
      replies: [{ ...earlier, messageSource: undefined, deleteAt: 0 }],
      next: null,
    });
    const started = deferred();
    const held = deferred();
    if (restored) {
      account.readPostAnchor.mockImplementationOnce(async (postId) => {
        started.resolve();
        await held.promise;
        return { postId, channelId: design, rootId: root.id, post: earlier };
      });
    }
    fireEvent.click(link);
    if (restored) {
      await started.promise;
      await restoreRoot(account);
      await act(async () => held.resolve());
    }
    await waitForPublishedReceipt(earlier.id);
    if (restored)
      expect(
        screen.getByRole("tab", { name: "Followed threads" }),
      ).toBeTruthy();
    expect(around.filter((id) => id === earlier.id).length).toBeGreaterThan(1);
    expect(account.readPostDestination).toHaveBeenCalledTimes(1);
    expect(account.readPostAnchor).toHaveBeenCalled();
  },
);

async function restoreRoot(account: ReturnType<typeof boot>["account"]) {
  await act(async () =>
    account.notifyChannelHistoryChanged(design, undefined, [
      { ...root, kind: "save", rootId: null, messageSource: null },
    ]),
  );
  await screen.findByRole("textbox", { name: "Reply in thread…" });
}

test.each([true, false])(
  "Back rechecks a pending reply after its root recovers (online %s)",
  async (online) => {
    const { account, link, earlier, source } = await openSavedIntervals();
    fireEvent.click(link);
    await waitForPublishedReceipt(earlier.id);
    await act(async () => refuseRoot(account));
    await restoreRoot(account);
    expect(screen.queryByRole("link", { name: "Earlier" })).toBeNull();
    const held = deferred();
    account.readPostAnchor.mockImplementationOnce(async (postId) => {
      await held.promise;
      account.notifyChannelHistoryChanged(design, undefined, [
        { ...source, kind: "save", messageSource: null },
      ]);
      return { postId, channelId: design, rootId: root.id, post: source };
    });
    if (!online) changeNetwork(false);
    fireEvent.click(await readingBack());
    if (!online) {
      await screen.findByText("Couldn’t go back: you’re offline");
      expect(observedReadingHistory().hasPrevious()).toBe(true);
      expect(account.readPostDestination).not.toHaveBeenCalled();
      const retry = await screen.findByRole("button", { name: "Try again" });
      changeNetwork(true);
      fireEvent.click(retry);
    }
    await waitFor(() => expect(account.readPostAnchor).toHaveBeenCalledOnce());
    expect(account.readPostDestination).toHaveBeenCalledOnce();
    expect(screen.queryByRole("link", { name: "Earlier" })).toBeNull();
    await act(async () => held.resolve());
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("link", { name: "Earlier" }),
      ),
    );
    expect(observedReadingHistory().hasPrevious()).toBe(false);
  },
);

test.each(["online", "delayed", "offline", "disconnect on return"] as const)(
  "returning to a saved reply outside the active slice works %s",
  async (mode) => {
    const { account, field, link, earlier, source, around } =
      await openSavedIntervals();
    const pages = account.readThreadPage.mock.calls.length;
    if (mode === "offline") {
      changeNetwork(false);
    }
    if (mode === "delayed")
      account.readPostDestination.mockImplementation(
        () => new Promise(() => {}),
      );
    fireEvent.click(link);
    await waitForPublishedReceipt(earlier.id);
    const back = await readingBack();
    expect(link.isConnected).toBe(false);
    if (mode === "disconnect on return") {
      changeNetwork(false);
    }
    fireEvent.click(back);
    await waitFor(() => expect(around).toEqual([earlier.id, source.id]));
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("link", { name: "Earlier" }),
      ),
    );
    expect(account.readPostDestination).not.toHaveBeenCalled();
    expect(account.readPostAnchor).not.toHaveBeenCalled();
    expect(account.readThreadPage.mock.calls.length).toBe(pages);
    expect(observedReadingHistory().hasPrevious()).toBe(false);
    expect(field.isConnected).toBe(true);
    expect((field as HTMLTextAreaElement).value).toBe("A draft");
    expect(account.markFollowedThreadRead).not.toHaveBeenCalled();
  },
);

test.each([
  "miss",
  "offline miss",
  "disconnect on hit",
  "disconnect on miss",
  "reconnect on miss",
  "denied",
  "deleted during return",
  "other deletion",
  "interrupted",
  "live refusal",
  "root",
  "channel",
  "deleted",
  "edited",
] as const)(
  "return from another saved interval handles a source that is %s",
  async (mode) => {
    const held = deferred();
    const started = deferred();
    const { account, field, link, earlier, source } = await openSavedIntervals(
      mode,
      {
        started,
        held,
      },
    );
    fireEvent.click(link);
    await waitForPublishedReceipt(earlier.id);
    const back = await readingBack();
    const target = screen.getByRole("link", { name: "Root" });
    if (mode === "offline miss" || mode === "reconnect on miss")
      changeNetwork(false);
    const pages = account.readThreadPage.mock.calls.length;
    fireEvent.click(back);
    await started.promise;
    expect(target.isConnected).toBe(true);
    expect(field.isConnected).toBe(true);
    expect(observedReadingHistory().hasPrevious()).toBe(true);
    expect(account.readPostDestination).not.toHaveBeenCalled();
    if (mode === "disconnect on hit" || mode === "disconnect on miss")
      changeNetwork(false);
    if (mode === "reconnect on miss") changeNetwork(true);
    if (mode === "deleted during return" || mode === "other deletion")
      await act(async () =>
        account.notifyChannelHistoryChanged(design, undefined, [
          {
            kind: "remove",
            channelId: design,
            id: mode === "other deletion" ? "x".repeat(26) : source.id,
          },
        ]),
      );
    if (mode === "live refusal") await act(async () => refuseRoot(account));
    if (mode === "interrupted") observedReadingHistory().interrupt();
    await act(async () => held.resolve());
    if (mode === "interrupted") {
      expect(observedReadingHistory().hasPrevious()).toBe(true);
      expect(screen.queryByText("Message unavailable")).toBeNull();
      expect(target.isConnected).toBe(true);
      return;
    }
    if (
      mode === "live refusal" ||
      mode === "root" ||
      mode === "deleted" ||
      mode === "channel"
    ) {
      await waitFor(() =>
        expect(observedReadingHistory().hasPrevious()).toBe(false),
      );
      await screen.findByText("Message unavailable");
      expect(screen.queryByRole("link", { name: "Earlier" })).toBeNull();
      expect(account.readPostDestination).not.toHaveBeenCalled();
      if (mode === "root") {
        await restoreRoot(account);
        expect(observedReadingHistory().hasPrevious()).toBe(false);
        expect(screen.queryByRole("link", { name: "Earlier" })).toBeNull();
      }
      return;
    }
    if (mode === "denied" || mode === "deleted during return") {
      await screen.findByText("Message unavailable");
      expect(target.isConnected).toBe(true);
      expect(screen.queryByRole("link", { name: "Earlier" })).toBeNull();
    } else if (mode === "edited") {
      await screen.findByText("Edited source without the link");
      await screen.findByText(
        "The link is gone because the message was edited",
      );
    } else {
      if (mode === "offline miss" || mode === "disconnect on miss") {
        await screen.findByText("Couldn’t go back: you’re offline");
        expect(target.isConnected).toBe(true);
        expect(observedReadingHistory().hasPrevious()).toBe(true);
        fireEvent.click(
          await screen.findByRole("button", { name: "Try again" }),
        );
      }
      await waitFor(() =>
        expect(document.activeElement).toBe(
          screen.getByRole("link", { name: "Earlier" }),
        ),
      );
    }
    expect(observedReadingHistory().hasPrevious()).toBe(false);
    expect(account.readPostDestination).toHaveBeenCalledTimes(
      mode === "miss" ||
        mode === "reconnect on miss" ||
        mode === "other deletion"
        ? 1
        : 0,
    );
    expect(account.readPostAnchor).toHaveBeenCalledTimes(
      mode === "miss" ||
        mode === "reconnect on miss" ||
        mode === "other deletion"
        ? 1
        : 0,
    );
    expect(account.readThreadPage.mock.calls.length).toBe(pages);
    expect(field.isConnected).toBe(true);
  },
);
