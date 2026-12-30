import {
  deferred,
  href,
  observedReadingHistory,
  openSyntheticDesign,
  pressBack,
  publishedConversation,
  waitForPublishedReceipt,
} from "./system-post-app.test-utils.ts";

// Install the native mocks before importing the application.

import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { isAndroid } from "../build-platform.ts";
import { design, reply, root, winter } from "./navigation-app.test-utils.tsx";
import * as savedLink from "./saved-link-return.ts";
import * as threadPane from "./ThreadPane.tsx";

function network(online: boolean) {
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(online);
  act(() => window.dispatchEvent(new Event(online ? "online" : "offline")));
}
afterEach(() => {
  if (!navigator.onLine) network(true);
});

const origin = {
  ...reply,
  message: `[Continue to the root](${href(root.id)})`,
};
async function leaveReply(cross = false) {
  const { account } = publishedConversation(
    `[Open reply](${href(reply.id)})`,
    cross,
  );
  if (!cross) await openSyntheticDesign();
  fireEvent.click(await screen.findByRole("link", { name: "Open reply" }));
  await waitForPublishedReceipt(reply.id);
  fireEvent.click(
    await screen.findByRole("link", { name: "Continue to the root" }),
  );
  await waitForPublishedReceipt(root.id);
  const back = await screen.findByRole("button", { name: /^Back to link/ });
  expect(
    screen.queryByRole("link", { name: "Continue to the root" }),
  ).toBeNull();
  account.readPostDestination.mockClear();
  account.readPostAnchor.mockClear();
  account.readThreadPage.mockClear();
  account.readThreadWindow.mockClear().mockResolvedValue({
    kind: "ready",
    root,
    replies: [origin],
    up: { kind: "end" },
    down: { kind: "end" },
  });
  return { account, back };
}

test("returning offline reopens the thread at the source reply", async () => {
  const { account, back } = await leaveReply();
  network(false);
  if (isAndroid) pressBack();
  else fireEvent.click(back);
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("link", { name: "Continue to the root" }),
    ),
  );
  expect(account.readThreadWindow).toHaveBeenCalledWith(
    expect.objectContaining({
      teamId: winter,
      channelId: design,
      rootId: root.id,
      position: { kind: "around", postId: origin.id },
    }),
    expect.anything(),
  );
  expect(account.readPostDestination).not.toHaveBeenCalled();
  expect(account.readPostAnchor).not.toHaveBeenCalled();
  expect(account.readThreadPage).not.toHaveBeenCalled();
  expect(observedReadingHistory().getSnapshot()?.rootId).toBeNull();
});

async function focused() {
  await waitFor(() => {
    const link = screen.getByRole("link", { name: "Continue to the root" });
    expect(link.closest(".thread-feed")).toBeTruthy();
    expect(document.activeElement).toBe(link);
    expect(link.closest("article")?.hasAttribute("data-post-arrival")).toBe(
      true,
    );
  });
}

test("a saved thread can be read while verification and the signed page are pending", async () => {
  const { account, back } = await leaveReply();
  const hold = deferred();
  const read = account.readPostDestination.getMockImplementation();
  const page = account.readThreadPage.getMockImplementation();
  if (!read || !page) throw new Error("Missing signed reads");
  account.readPostDestination.mockImplementation(async (...args) => {
    await hold.promise;
    return read(...args);
  });
  account.readThreadPage.mockImplementation(async (...args) => {
    await hold.promise;
    return page(...args);
  });
  try {
    fireEvent.click(back);
    await focused();
    expect(account.readThreadWindow).toHaveBeenCalledTimes(1);
    expect(account.readPostAnchor).not.toHaveBeenCalled();
    expect(account.readPostDestination).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => hold.resolve());
  }
  await waitFor(() =>
    expect(account.readPostAnchor).toHaveBeenCalledWith(
      reply.id,
      expect.anything(),
      design,
    ),
  );
  await focused();
});

test.each([
  "missing",
  "denied",
  "wrong root",
  "deleted root",
  "deleted reply",
] as const)(
  "return checks the saved thread before selecting it (%s)",
  async (mode) => {
    const { account, back } = await leaveReply();
    const read = account.readThreadWindow.getMockImplementation();
    if (!read) throw new Error("Missing saved thread");
    account.readThreadWindow.mockImplementationOnce(async (...args) => {
      if (mode === "missing") return { kind: "missing" };
      if (mode === "denied") return { kind: "unavailable", reason: "reply" };
      if (mode === "wrong root")
        return {
          kind: "ready",
          root,
          replies: [{ ...origin, rootId: "z".repeat(26) }],
          up: { kind: "end" },
          down: { kind: "end" },
        };
      account.notifyChannelHistoryChanged(design, undefined, [
        {
          kind: "remove",
          id: mode === "deleted root" ? root.id : reply.id,
          channelId: design,
        },
      ]);
      return read(...args);
    });
    network(false);
    fireEvent.click(back);
    await screen.findByText(
      mode === "missing"
        ? "Couldn’t go back: you’re offline"
        : "Message unavailable",
    );
    expect(
      screen.queryByRole("link", { name: "Continue to the root" }),
    ).toBeNull();
    expect(account.readPostDestination).not.toHaveBeenCalled();
    expect(observedReadingHistory().getSnapshot()?.rootId).toBe(
      mode === "missing" ? root.id : null,
    );
    if (mode === "missing") {
      network(true);
      fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
      await focused();
    }
  },
);

test.each(["missing", "storage"])(
  "a %s thread interval falls back to signed navigation",
  async (failure) => {
    const { account, back } = await leaveReply();
    if (failure === "storage")
      account.readThreadWindow.mockRejectedValueOnce(
        "history_storage_unavailable",
      );
    else account.readThreadWindow.mockResolvedValueOnce({ kind: "missing" });
    fireEvent.click(back);
    await focused();
    expect(account.readPostDestination).toHaveBeenCalledTimes(1);
    expect(account.readPostAnchor).toHaveBeenCalledWith(
      root.id,
      expect.anything(),
    );
  },
);

test.each(["unchanged", "edited", "missing", "signed fallback"])(
  "a root link reopens the start of the thread (%s during selection)",
  async (change) => {
    const { account, source } = publishedConversation(
      `[Open reply](${href(reply.id)})`,
    );
    const fromRoot = {
      ...root,
      message: `[Read the source](${href(source.id)})`,
    };
    account.readThreadPage.mockResolvedValue({
      kind: "page",
      root: { ...fromRoot, rootId: "", deleteAt: 0, messageSource: undefined },
      replies: [{ ...reply, deleteAt: 0, messageSource: undefined }],
      next: null,
    });
    account.readThreadWindow.mockResolvedValue({
      kind: "ready",
      root: fromRoot,
      replies: [reply],
      up: { kind: "end" },
      down: { kind: "end" },
    });
    await openSyntheticDesign();
    fireEvent.click(await screen.findByRole("link", { name: "Open reply" }));
    await waitForPublishedReceipt(reply.id);
    const link = (
      await screen.findAllByRole("link", { name: "Read the source" })
    ).find((el) => el.closest(".thread-feed"));
    if (!link) throw new Error("Missing root link");
    fireEvent.click(link);
    await waitForPublishedReceipt(source.id);
    account.readThreadWindow.mockClear();
    if (change !== "unchanged") {
      const select = account.selectSidebarChannel.getMockImplementation();
      if (!select) throw Error("Missing sidebar");
      account.selectSidebarChannel.mockImplementationOnce(async (...args) => {
        const receipt = await select(...args);
        account.notifyChannelHistoryChanged(design, undefined, [
          { ...reply, kind: "save", message: "Edited while returning" },
        ]);
        if (change !== "edited")
          account.readThreadWindow.mockResolvedValueOnce({ kind: "missing" });
        else
          account.readThreadWindow.mockResolvedValue({
            kind: "ready",
            root: fromRoot,
            replies: [{ ...reply, message: "Edited while returning" }],
            up: { kind: "end" },
            down: { kind: "end" },
          });
        return receipt;
      });
    }
    account.readPostDestination.mockClear();
    if (change !== "signed fallback") network(false);
    fireEvent.click(
      await screen.findByRole("button", { name: /^Back to link/ }),
    );
    if (change === "missing") {
      await waitFor(() =>
        expect(account.readThreadWindow).toHaveBeenCalledTimes(2),
      );
      expect(
        await screen.findByRole("button", { name: "Try again" }),
      ).toBeTruthy();
      expect(observedReadingHistory().getSnapshot()?.rootId).toBe(root.id);
      return;
    }
    if (change === "signed fallback") {
      await waitFor(() =>
        expect(account.readPostDestination).toHaveBeenCalled(),
      );
      expect(account.replaceSidebarSelection).toHaveBeenCalled();
    }
    if (change === "edited") await screen.findByText("Edited while returning");
    await waitFor(() => {
      expect(document.activeElement?.textContent).toBe("Read the source");
      expect(document.activeElement?.closest(".thread-feed")).toBeTruthy();
    });
    expect(account.readThreadWindow.mock.calls[0]?.[0].position).toEqual({
      kind: "unread",
      lastViewedAt: 0,
    });
  },
);

test("two offline steps restore the reply draft and then the original team", async () => {
  const { account, back } = await leaveReply(true);
  network(false);
  fireEvent.click(back);
  await focused();
  await waitFor(() =>
    expect(
      screen
        .getByRole("link", { name: "Continue to the root" })
        .closest(".channels-thread")
        ?.querySelector("textarea")?.value,
    ).toBe("Unfinished reply"),
  );
  fireEvent.click(await screen.findByRole("button", { name: /^Back to link/ }));
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("link", { name: "Open reply" }),
    ),
  );
  expect((await account.readJoinedTeams())?.selectedTeam).toBe(winter);
  expect(observedReadingHistory().hasPrevious()).toBe(false);
  expect(account.readPostDestination).not.toHaveBeenCalled();
});

test("a reply committed during an offline miss is read again before reporting a gap", async () => {
  const { account, back } = await leaveReply();
  account.readThreadWindow.mockImplementationOnce(async () => {
    account.notifyChannelHistoryChanged(design, undefined, [
      { ...origin, kind: "save" },
    ]);
    return { kind: "missing" };
  });
  network(false);
  fireEvent.click(back);
  await focused();
  expect(account.readThreadWindow).toHaveBeenCalledTimes(2);
  expect(account.readPostDestination).not.toHaveBeenCalled();
});

test("a late denial hides the saved reply without refocusing the channel", async () => {
  const { account, back } = await leaveReply();
  const hold = deferred();
  const read = account.readPostDestination.getMockImplementation();
  if (!read) throw new Error("Missing destination fixture");
  account.readPostDestination.mockImplementationOnce(async (...args) => {
    const result = await read(...args);
    if (!result.team) throw new Error("Missing team");
    await hold.promise;
    return { ...result, channel: { ...result.channel, joined: false } };
  });
  try {
    fireEvent.click(back);
    await focused();
  } finally {
    await act(async () => hold.resolve());
  }
  await screen.findByText("Message unavailable");
  expect(
    screen.queryByRole("link", { name: "Continue to the root" }),
  ).toBeNull();
});

test("a delayed local return cannot reopen a reply after the conversation changes", async () => {
  const { account, back } = await leaveReply();
  const hold = deferred();
  const read = account.readThreadWindow.getMockImplementation();
  if (!read) throw new Error("Missing window fixture");
  account.readThreadWindow.mockImplementationOnce(async (...args) => {
    const result = await read(...args);
    await hold.promise;
    return result;
  });
  try {
    fireEvent.click(back);
    await waitFor(() => expect(account.readThreadWindow).toHaveBeenCalled());
    const menu = screen.queryByRole("button", { name: "Open channels" });
    if (menu) fireEvent.click(menu);
    fireEvent.click(await screen.findByRole("button", { name: /^(# )?Home$/ }));
    await screen.findByRole("textbox", { name: "Message #Home…" });
  } finally {
    await act(async () => hold.resolve());
  }
  expect(
    screen.queryByRole("link", { name: "Continue to the root" }),
  ).toBeNull();
  expect(screen.getByRole("textbox", { name: "Message #Home…" })).toBeTruthy();
});

test.each(["offline", "online", "storage offline", "storage online"])(
  "a replacement channel miss keeps the reply Back step (%s)",
  async (mode) => {
    const online = mode.endsWith("online");
    const { account, back } = await leaveReply();
    const watch = savedLink.watchChannelReturn;
    const gate = vi
      .spyOn(savedLink, "watchChannelReturn")
      .mockImplementationOnce((...args) => {
        const observer = watch(...args);
        return {
          ...observer,
          take() {
            account.notifyChannelHistoryChanged(design, undefined, [
              { ...root, kind: "save", message: "Edited root" },
            ]);
            if (mode.startsWith("storage")) {
              account.readChannelWindow.mockRejectedValueOnce(
                "history_storage_unavailable",
              );
              return observer.take();
            }
            if (online) {
              const read = account.readChannelWindow.getMockImplementation();
              if (!read) throw Error("Missing window fixture");
              account.readChannelWindow.mockImplementationOnce(
                async (...params) => {
                  const page = await read(...params);
                  account.notifyChannelHistoryChanged(design, undefined, [
                    { ...root, kind: "save", message: "Edited again" },
                  ]);
                  return page;
                },
              );
            } else account.readChannelWindow.mockResolvedValueOnce(null);
            account.readChannelWindow.mockResolvedValueOnce(null);
            return observer.take();
          },
        };
      });
    if (!online) network(false);
    try {
      fireEvent.click(back);
      if (online) {
        await focused();
        expect(account.readPostDestination).toHaveBeenCalled();
        return;
      }
      await screen.findByText("Couldn’t go back: you’re offline");
      expect(observedReadingHistory().getSnapshot()?.postId).toBe(reply.id);
      expect(account.readThreadWindow).toHaveBeenCalledTimes(1);
      expect(account.readPostDestination).not.toHaveBeenCalled();
      fireEvent.click(
        await screen.findByRole("button", {
          name: "Try again",
          description: /Couldn’t go back/,
        }),
      );
      await focused();
    } finally {
      gate.mockRestore();
    }
  },
);

function HeldPane({
  children,
  release,
}: {
  children: React.ReactNode;
  release: (show: () => void) => void;
}) {
  const [ready, setReady] = useState(false);
  release(() => setReady(true));
  return ready ? children : null;
}

test.each([
  "unchanged",
  "expired offline",
  "expired online",
  "dismissed",
  "storage offline",
  "storage online",
  "refused",
])("a delayed pane takes the prepared replies (%s)", async (mode) => {
  const { account, back } = await leaveReply();
  const Pane = threadPane.ThreadPane;
  let mount: (() => void) | undefined;
  const gate = vi
    .spyOn(threadPane, "ThreadPane")
    .mockImplementation((props) => (
      <HeldPane
        release={(show) => {
          mount = show;
        }}
      >
        <Pane {...props} />
      </HeldPane>
    ));
  if (mode === "unchanged" || mode.endsWith("offline") || mode === "refused")
    network(false);
  try {
    fireEvent.click(back);
    await waitFor(() => expect(mount).toBeDefined());
    if (mode === "dismissed") {
      fireEvent.keyDown(window, { key: "Escape" });
      await waitFor(() =>
        expect(account.readPostDestination).toHaveBeenCalled(),
      );
      expect(
        screen.queryByRole("link", { name: "Continue to the root" }),
      ).toBeNull();
      return;
    }
    if (mode !== "unchanged") {
      act(() =>
        account.notifyChannelHistoryChanged(design, undefined, [
          { ...origin, kind: "save", message: "Edited" },
        ]),
      );
    }
    const windowRead = account.readThreadWindow.getMockImplementation();
    const signed = account.readThreadPage.getMockImplementation();
    if (!windowRead || !signed) throw new Error("Missing fixtures");
    const hold = deferred();
    if (mode === "refused") {
      account.readThreadWindow.mockResolvedValueOnce({
        kind: "unavailable",
        reason: "reply",
      });
      await act(async () => mount?.());
      network(true);
      await waitFor(() =>
        expect(account.readPostDestination).toHaveBeenCalled(),
      );
      expect(
        screen.queryByRole("link", { name: "Continue to the root" }),
      ).toBeNull();
      return;
    }
    account.readThreadWindow.mockResolvedValue({ kind: "missing" });
    if (mode.startsWith("storage"))
      account.readThreadWindow.mockRejectedValueOnce(
        "history_storage_unavailable",
      );
    account.readThreadPage.mockImplementation(async (...args) => {
      await hold.promise;
      account.readThreadWindow.mockImplementation(windowRead);
      return signed(...args);
    });
    await act(async () => mount?.());
    if (mode.endsWith("offline")) {
      await screen.findByText("Couldn’t go back: you’re offline");
      expect(
        screen.queryByRole("link", { name: "Continue to the root" }),
      ).toBeNull();
      expect(observedReadingHistory().getSnapshot()?.postId).toBe(reply.id);
      gate.mockRestore();
      network(true);
      fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    }
    if (mode !== "unchanged") {
      await waitFor(() => expect(account.readThreadPage).toHaveBeenCalled());
      expect(
        screen.queryByRole("link", { name: "Continue to the root" }),
      ).toBeNull();
      gate.mockRestore();
    }
    await act(async () => hold.resolve());
    await focused();
    if (mode === "unchanged")
      expect(account.readThreadWindow).toHaveBeenCalledTimes(1);
    else expect(account.readPostDestination).toHaveBeenCalled();
  } finally {
    gate.mockRestore();
  }
});

test("an edit during cross-team verification reopens both windows offline", async () => {
  const { account, source } = publishedConversation(
    `[Open reply](${href(reply.id)})`,
    true,
  );
  const fromReply = {
    ...reply,
    message: `[Read the source](${href(source.id)})`,
  };
  const anchor = account.readPostAnchor.getMockImplementation();
  const sidebar = account.readTeamSidebar.getMockImplementation();
  if (!anchor || !sidebar) throw Error("Missing fixtures");
  account.readPostAnchor.mockImplementation(async (...args) =>
    args[0] === reply.id
      ? {
          postId: reply.id,
          rootId: root.id,
          channelId: design,
          post: fromReply,
        }
      : anchor(...args),
  );
  account.readThreadPage.mockResolvedValue({
    kind: "page",
    root: { ...root, rootId: "", deleteAt: 0, messageSource: undefined },
    replies: [{ ...fromReply, deleteAt: 0, messageSource: undefined }],
    next: null,
  });
  fireEvent.click(await screen.findByRole("link", { name: "Open reply" }));
  await waitForPublishedReceipt(reply.id);
  fireEvent.click(await screen.findByRole("link", { name: "Read the source" }));
  await waitForPublishedReceipt(source.id);
  const saved = {
    kind: "ready",
    root,
    replies: [fromReply],
    up: { kind: "end" },
    down: { kind: "end" },
  } as const;
  account.readThreadWindow
    .mockClear()
    .mockResolvedValue({ ...saved, replies: [fromReply] });
  let changed = false;
  account.readTeamSidebar.mockImplementation(async (...args) => {
    const snapshot = await sidebar(...args);
    if (!changed && args[1]?.requireSelected) {
      changed = true;
      const edited = {
        ...fromReply,
        message: `Edited ${fromReply.message}`,
        updateAt: 1001,
      };
      account.readThreadWindow.mockResolvedValue({
        ...saved,
        replies: [edited],
      });
      account.notifyChannelHistoryChanged(design, undefined, [
        { ...edited, kind: "save" },
      ]);
    }
    return snapshot;
  });
  network(false);
  fireEvent.click(await screen.findByRole("button", { name: /^Back to link/ }));
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("link", { name: "Read the source" }),
    ),
  );
  expect(changed).toBe(true);
  expect(document.activeElement?.closest("article")?.textContent).toContain(
    "Edited",
  );
  expect(account.readThreadWindow).toHaveBeenCalledTimes(2);
});
