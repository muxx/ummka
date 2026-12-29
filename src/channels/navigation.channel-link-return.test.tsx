import {
  deferred,
  href,
  observedReadingHistory,
  pressBack,
  publishedConversation,
  waitForPublishedReceipt,
} from "./system-post-app.test-utils.ts";

// Install the native mocks before importing the application.

import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { isAndroid, isMobile } from "../build-platform.ts";
import { home, reply } from "./navigation-app.test-utils.tsx";

function network(online: boolean) {
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(online);
  act(() => window.dispatchEvent(new Event(online ? "online" : "offline")));
}
async function follow() {
  const { account, source, targetInfo } = publishedConversation(
    `[First](${href(reply.id)}) [Second](${href(reply.id)})`,
  );
  source.channelId = home;
  account.readPostDestination.mockImplementation(async (id) =>
    id === source.id
      ? {
          ...targetInfo,
          postId: id,
          channel: { ...targetInfo.channel, id: home, displayName: "Home" },
        }
      : { ...targetInfo, postId: id },
  );
  const link = await screen.findByRole("link", { name: "Second" });
  fireEvent.click(link);
  await waitForPublishedReceipt(reply.id);
  const back = await screen.findByRole("button", { name: /^Back to link/ });
  account.readChannelWindow.mockClear();
  account.readPostDestination.mockClear();
  account.readPostAnchor.mockClear();
  return { account, source, back };
}
async function landed() {
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("link", { name: "Second" }),
    ),
  );
  expect(
    document.activeElement
      ?.closest("article")
      ?.hasAttribute("data-post-arrival"),
  ).toBe(true);
  expect(observedReadingHistory().hasPrevious()).toBe(false);
  expect(
    screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message #Home…" })
      .value,
  ).toBe("Original unfinished draft");
}
test.each(["offline", "slow", "failure"])(
  "channel link return shows saved history before verification (%s)",
  async (mode) => {
    const { account, source, back } = await follow();
    const hold = deferred();
    const read = account.readPostDestination.getMockImplementation();
    if (!read) throw new Error("Missing destination fixture");
    if (mode === "offline") network(false);
    else
      account.readPostDestination.mockImplementationOnce(async (...args) => {
        await hold.promise;
        if (mode === "failure") throw new TypeError("Connection lost");
        return read(...args);
      });
    try {
      if (isAndroid && mode === "offline") pressBack();
      else fireEvent.click(back);
      await landed();
      expect(account.readChannelWindow).toHaveBeenCalledWith(
        expect.objectContaining({
          channelId: home,
          kind: "around",
          postId: source.id,
        }),
        expect.anything(),
      );
      expect(
        account.readChannelWindow.mock.calls.filter(
          ([q]) => q.kind === "around" && q.postId === source.id,
        ),
      ).toHaveLength(1);
      expect(account.readPostAnchor).not.toHaveBeenCalled();
      if (mode === "offline") {
        expect(account.readPostDestination).not.toHaveBeenCalled();
        network(true);
      }
      await waitFor(() =>
        expect(account.readPostDestination).toHaveBeenCalledTimes(1),
      );
      await act(async () => hold.resolve());
      if (mode !== "failure")
        await waitFor(() =>
          expect(account.readPostAnchor).toHaveBeenCalledTimes(1),
        );
      await landed();
    } finally {
      hold.resolve();
      if (!navigator.onLine) network(true);
    }
  },
);
test("channel link return keeps the step on an offline miss and retries online", async () => {
  const { account, back } = await follow();
  account.readChannelWindow.mockResolvedValueOnce(null);
  network(false);
  try {
    fireEvent.click(back);
    await screen.findByText("Couldn’t go back: you’re offline");
    expect(observedReadingHistory().hasPrevious()).toBe(true);
    expect(account.readPostDestination).not.toHaveBeenCalled();
    expect(
      screen.getByText("Continue to the root").closest(".thread-feed"),
    ).toBeTruthy();
  } finally {
    network(true);
  }
  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
  await landed();
});
test("channel link return falls back to signed navigation on a missing window", async () => {
  const { account, back } = await follow();
  account.readChannelWindow.mockResolvedValueOnce(null);
  fireEvent.click(back);
  await landed();
  expect(account.readPostAnchor).toHaveBeenCalledTimes(1);
  expect(account.readPostDestination).toHaveBeenCalledTimes(1);
});
test("channel link return refuses a channel the reader has left", async () => {
  const { account, back } = await follow();
  const read = account.readTeamSidebar.getMockImplementation();
  if (!read) throw new Error("Missing sidebar fixture");
  account.readTeamSidebar.mockImplementationOnce(async (team) => {
    const sidebar = await read(team);
    if (!sidebar) throw new Error("Missing channels");
    return {
      ...sidebar,
      data: {
        ...sidebar.data,
        channels: sidebar.data.channels.filter((c) => c.id !== home),
      },
    };
  });
  fireEvent.click(back);
  await screen.findByText("Message unavailable");
  expect(account.readChannelWindow).not.toHaveBeenCalled();
  expect(account.readPostDestination).not.toHaveBeenCalled();
  expect(observedReadingHistory().hasPrevious()).toBe(false);
});
test.each(["deleted", "lost access", "disconnect"])(
  "channel link return during SQLite read (%s)",
  async (mode) => {
    const { account, source, back } = await follow();
    const hold = deferred();
    const read = account.readChannelWindow.getMockImplementation();
    if (!read) throw new Error("Missing window fixture");
    account.readChannelWindow.mockImplementationOnce(async (...args) => {
      const page = await read(...args);
      await hold.promise;
      return page;
    });
    fireEvent.click(back);
    await waitFor(() => expect(account.readChannelWindow).toHaveBeenCalled());
    try {
      if (mode === "disconnect") network(false);
      else
        act(() =>
          account.notifyChannelHistoryChanged(
            home,
            undefined,
            mode === "deleted"
              ? [{ kind: "remove", id: source.id, channelId: home }]
              : undefined,
            undefined,
            undefined,
            mode === "lost access"
              ? [{ kind: "unavailable", postId: source.id }]
              : undefined,
          ),
        );
      await act(async () => hold.resolve());
      if (mode === "disconnect") await landed();
      else {
        expect(screen.queryByRole("link", { name: "Second" })).toBeNull();
        expect(
          screen.getByText("Continue to the root").closest(".thread-feed"),
        ).toBeTruthy();
      }
      expect(account.readPostDestination).not.toHaveBeenCalled();
    } finally {
      if (!navigator.onLine) network(true);
    }
  },
);
test.each(["deleted", "edited", "moved on"])(
  "channel link return reconciles a late check (%s)",
  async (mode) => {
    const { account, source, back } = await follow();
    const hold = deferred();
    let signal: AbortSignal | undefined;
    account.readPostAnchor.mockImplementationOnce(async (postId, active) => {
      signal = active;
      await hold.promise;
      return mode === "edited"
        ? {
            postId,
            channelId: home,
            rootId: null,
            post: {
              ...source,
              editAt: 800,
              updateAt: 800,
              message: "New body",
            },
          }
        : { postId, channelId: home, post: null, deleted: true as const };
    });
    fireEvent.click(back);
    await landed();
    await waitFor(() => expect(signal).toBeDefined());
    if (mode === "moved on") {
      if (isMobile)
        fireEvent.click(screen.getByRole("button", { name: "Open channels" }));
      fireEvent.click(
        await screen.findByRole("button", { name: /^(# )?Design$/ }),
      );
      await waitFor(() => expect(signal?.aborted).toBe(true));
    }
    await act(async () => hold.resolve());
    if (mode === "deleted") {
      await screen.findByText("Message unavailable");
      expect(screen.queryByRole("link", { name: "Second" })).toBeNull();
    } else if (mode === "edited") {
      await waitFor(() =>
        expect(account.refreshChannelHistory).toHaveBeenCalledWith(
          expect.objectContaining({
            kind: "focused",
            postId: source.id,
            channelId: home,
          }),
          expect.anything(),
        ),
      );
    } else {
      expect(screen.queryByText("Message unavailable")).toBeNull();
      await screen.findByRole("textbox", { name: "Message #Design…" });
    }
  },
);

test("channel link return drops the restored view after signed departure", async () => {
  const { account, back } = await follow();
  const read = account.readPostDestination.getMockImplementation();
  if (!read) throw new Error("Missing destination fixture");
  const hold = deferred();
  account.readPostDestination.mockImplementationOnce(async (...args) => {
    const destination = await read(...args);
    if (!destination.team) throw new Error("Missing team");
    await hold.promise;
    return {
      ...destination,
      channel: { ...destination.channel, joined: false },
    };
  });
  fireEvent.click(back);
  await landed();
  await act(async () => hold.resolve());
  await screen.findByText("Message unavailable");
  expect(screen.queryByRole("link", { name: "Second" })).toBeNull();
  expect(account.readPostAnchor).not.toHaveBeenCalled();
});
test("channel link return restores the edited saved row if the link is gone", async () => {
  const { source, back } = await follow();
  network(false);
  try {
    source.message = "Corrected in local history";
    fireEvent.click(back);
    await screen.findByText("The link is gone because the message was edited");
    const row = screen.getByText(source.message).closest("article");
    expect(document.activeElement).toBe(row);
    expect(observedReadingHistory().hasPrevious()).toBe(false);
  } finally {
    network(true);
  }
});

test("channel link return rejects a deletion after selection before the timeline subscribes", async () => {
  const { account, source, back } = await follow();
  const read = account.readJoinedTeams.getMockImplementation();
  if (!read) throw new Error("Missing team directory");
  let deleted = false;
  // The selection checks membership, accepts the request and reads the directory again.
  account.readJoinedTeams
    .mockImplementationOnce(read)
    .mockImplementationOnce((...args) => {
      deleted = true;
      account.readChannelWindow.mockResolvedValue(null);
      account.notifyChannelHistoryChanged(home, undefined, [
        { kind: "remove", channelId: home, id: source.id },
      ]);
      return read(...args);
    });
  network(false);
  try {
    const frames: string[] = [];
    const observer = new MutationObserver((records) => {
      for (const record of records)
        for (const node of record.addedNodes)
          if (node.textContent?.includes("Second")) frames.push("deleted row");
    });
    observer.observe(document.body, { subtree: true, childList: true });
    try {
      await act(async () => fireEvent.click(back));
      await screen.findByRole("textbox", { name: "Message #Home…" });
      expect(deleted).toBe(true);
      expect(frames).toEqual([]);
      expect(screen.queryByRole("link", { name: "Second" })).toBeNull();
      expect(account.readPostDestination).not.toHaveBeenCalled();
    } finally {
      observer.disconnect();
    }
  } finally {
    network(true);
  }
});

test.each([
  "neighbor removed",
  "source edited",
  "older history restricted",
  "reaction",
])(
  "channel return re-reads saved changes after selection (%s)",
  async (mode) => {
    const { account, source, back } = await follow();
    const read = account.readJoinedTeams.getMockImplementation();
    if (!read) throw new Error("Missing team directory");
    const neighbor = { ...source, id: "n".repeat(26), message: "Neighbor" };
    const page = {
      older: { kind: "end" },
      newer: { kind: "end" },
      firstInaccessiblePostTime: 0,
    } as const;
    account.readChannelWindow.mockResolvedValueOnce({
      ...page,
      posts: [{ ...source }, neighbor],
    });
    account.readJoinedTeams
      .mockImplementationOnce(read)
      .mockImplementationOnce((...args) => {
        if (mode === "neighbor removed")
          account.notifyChannelHistoryChanged(home, undefined, [
            { kind: "remove", channelId: home, id: neighbor.id },
          ]);
        else if (mode === "reaction") {
          const reactions = [
            {
              postId: source.id,
              channelId: home,
              userId: source.userId,
              emojiName: "eyes",
              createAt: 1,
              updateAt: 1,
              deleteAt: 0,
              remoteId: null,
            },
          ];
          account.readChannelWindow.mockResolvedValue({
            posts: [{ ...source, reactions, reactionObservation: "12" }],
            ...page,
          });
          account.notifyReaction(new AbortController().signal, {
            postId: source.id,
            channelId: home,
            reactions,
            observation: "12",
          });
        } else if (mode === "older history restricted") {
          const time = source.createAt - 1;
          account.readChannelWindow.mockResolvedValue({
            posts: [source],
            ...page,
            firstInaccessiblePostTime: time,
          });
          account.notifyChannelHistoryChanged(
            home,
            undefined,
            undefined,
            undefined,
            undefined,
            [{ kind: "cutoff", time }],
          );
        } else {
          source.message = "Corrected during return";
          account.notifyChannelHistoryChanged(home, undefined, [
            { ...source, kind: "save" },
          ]);
        }
        return read(...args);
      });
    network(false);
    try {
      fireEvent.click(back);
      if (mode !== "source edited") await landed();
      else {
        await screen.findByText(
          "The link is gone because the message was edited",
        );
        expect(document.activeElement).toBe(
          screen.getByText(source.message).closest("article"),
        );
      }
      if (mode === "reaction")
        expect(screen.getByLabelText(/^Reaction eyes, 1/)).toBeTruthy();
      expect(screen.queryByText(neighbor.message)).toBeNull();
      expect(account.readPostDestination).not.toHaveBeenCalled();
    } finally {
      network(true);
    }
  },
);
