import {
  type Connection,
  deferred,
  mount,
} from "./workspace-thread-mount.test-utils.tsx";

// Install native mocks before importing the workspace.

import { fireEvent, screen, within } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { ResponseError } from "../../vendor/mattermost/index.js";
import { resizeWorkspace } from "./workspace-dom.test-utils.ts";
import { localRoot, page, reply, root } from "./workspace-thread.test-utils.ts";
import { enterSearch } from "./workspace-thread-actions.test-utils.tsx";

const replies = [1, 2, 3].map((i) => ({
  ...reply,
  id: String(i).padStart(26, "p"),
  rootId: root.id,
  createAt: root.createAt + i,
  updateAt: root.createAt + i,
  message: `Cached row ${i}`,
}));
const rows = replies.map((row) => ({ ...row, messageSource: null }));
const full = {
  kind: "ready",
  root: localRoot(),
  replies: rows,
  up: { kind: "end" },
  down: { kind: "end" },
} as const;
const partial = {
  ...full,
  replies: rows.slice(-1),
  up: { kind: "remote", cursor: rows[2] },
} as const;
const gap = "Earlier replies haven’t been loaded.";
const button = (name: string | RegExp) => screen.findByRole("button", { name });

async function openChannelThread(width = 1420) {
  resizeWorkspace(width);
  const account = mount(true);
  Object.assign(account.accountConnection, {
    readReceivedReactions: async () => ({
      membership: "0",
      items: [],
      next: null,
    }),
    refreshReceivedReactions: async () => "updated",
    subscribeToReactionActivity: () => vi.fn(),
    openRecentMentions: async () => ({
      filterKey: "mentions",
      readPage: async () => ({
        page: 0,
        items: [],
        firstInaccessiblePostTime: 0,
        nextPage: null,
      }),
    }),
    subscribeToSavedPostWrites: () => vi.fn(),
    readSavedPosts: async () => ({ items: [], firstInaccessiblePostTime: 0 }),
  } satisfies Partial<Connection>);
  // Only the last reply is known at selection. The first server page
  // commits its missing neighbours before the reader leaves the thread.
  account.readThreadWindow
    .mockResolvedValueOnce(partial)
    .mockResolvedValue(full);
  account.readThreadPage.mockImplementation(async ({ direction }) => ({
    ...page,
    replies: direction === "up" ? replies.slice(0, 2).reverse() : [],
  }));
  fireEvent.click(await button(/Open thread, 1 reply/));
  await screen.findByText(rows[0].message);
  expect(screen.getByText(rows[2].message)).toBeTruthy();
  expect(account.readThreadWindow.mock.invocationCallOrder[1]).toBeGreaterThan(
    account.readThreadPage.mock.invocationCallOrder[0],
  );
  account.readThreadPage.mockImplementation(() => new Promise(() => {}));
  return account;
}

async function cover(panel: string) {
  if (panel === "Search results") {
    await enterSearch();
    await screen.findByText("Found in search");
    return () => {
      fireEvent.keyDown(window, { key: "Escape" });
      const close = screen.queryByRole("button", { name: "Close search" });
      if (close) fireEvent.click(close);
    };
  }
  const toggle = await button(
    panel === "Reactions" ? /Reactions to my messages/ : panel,
  );
  fireEvent.click(toggle);
  await screen.findByRole("complementary", { name: panel });
  return () => fireEvent.click(toggle);
}

test.each(["Reactions", "Mentions", "Saved messages", "Search results"])(
  "returning from %s shows committed replies before the network answers",
  async (panel) => {
    await openChannelThread();
    for (let visit = 0; visit < 2; visit++) {
      const back = await cover(panel);
      back();
      const thread = within(
        await screen.findByRole("complementary", { name: "Thread" }),
      );
      await thread.findByText(rows[2].message);
      expect(thread.queryByText(gap)).toBeNull();
      expect(thread.getByText(rows[0].message)).toBeTruthy();
    }
  },
);

test("returning does not replay a deleted reply during the local read", async () => {
  const account = await openChannelThread();
  const back = await cover("Reactions");
  const wait = deferred<void>();
  account.readThreadWindow.mockImplementation(async () => {
    await wait.promise;
    return {
      ...full,
      replies: [
        rows[0],
        { ...rows[1], message: "Revised reply", updateAt: 300 },
      ],
    };
  });
  back();
  const pane = within(
    await screen.findByRole("complementary", { name: "Thread" }),
  );
  expect(pane.queryByText(rows[2].message)).toBeNull();
  wait.resolve();
  await pane.findByText("Revised reply");
  expect(pane.queryByText(rows[2].message)).toBeNull();
});

test("returning respects a new local denial", async () => {
  const account = await openChannelThread();
  const back = await cover("Reactions");
  account.readThreadWindow.mockResolvedValue({
    kind: "unavailable",
    reason: "root",
  });
  account.readPostAnchor.mockRejectedValue(
    new ResponseError(new Response(null, { status: 403 })),
  );
  back();
  await screen.findByText("This thread is no longer available.");
  expect(screen.queryByText(rows[2].message)).toBeNull();
});

test("a real gap remains when the latest saved window is partial", async () => {
  const account = await openChannelThread();
  const back = await cover("Reactions");
  account.readThreadWindow.mockResolvedValue({
    ...partial,
    replies: [{ ...rows[2], message: "Latest fragment", updateAt: 301 }],
  });
  back();
  await screen.findByText("Latest fragment");
  expect(screen.getByText(gap)).toBeTruthy();
  expect(screen.queryByText(rows[0].message)).toBeNull();
});

test("a compact thread also returns to its saved history", async () => {
  await openChannelThread(390);
  const back = await cover("Saved messages");
  back();
  await screen.findByText(rows[2].message);
  expect(screen.getByText(rows[0].message)).toBeTruthy();
});
