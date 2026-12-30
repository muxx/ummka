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
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { isAndroid, isMobile, targetPlatform } from "../build-platform.ts";
import { home, reply, summer, winter } from "./navigation-app.test-utils.tsx";
import { simulateBarCollapse } from "./workspace-dom.test-utils.ts";

function network(online: boolean) {
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(online);
  act(() => window.dispatchEvent(new Event(online ? "online" : "offline")));
}
afterEach(() => {
  if (!navigator.onLine) network(true);
});
async function follow(cross = false) {
  const { account, source, targetInfo } = publishedConversation(
    `[First](${href(reply.id)}) [Second](${href(reply.id)})`,
    cross,
  );
  if (!cross) {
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
  }
  fireEvent.click(await screen.findByRole("link", { name: "Second" }));
  await waitForPublishedReceipt(reply.id);
  const back = await screen.findByRole("button", { name: /^Back to link/ });
  account.readChannelWindow.mockClear();
  account.readPostDestination.mockClear();
  account.readPostAnchor.mockClear();
  account.recordChannelVisit.mockClear();
  return { account, source, back };
}
async function landed() {
  await waitFor(() => {
    expect(
      screen.getByRole<HTMLTextAreaElement>("textbox", {
        name: "Message #Home…",
      }).value,
    ).toBe("Original unfinished draft");
    const link = screen.getByRole("link", { name: "Second" });
    expect(document.activeElement).toBe(link);
    expect(link.closest("article")?.hasAttribute("data-post-arrival")).toBe(
      true,
    );
    expect(observedReadingHistory().hasPrevious()).toBe(false);
  });
}
test("a late cross-team draft leaves the original link focused", async () => {
  const { account, back } = await follow(true);
  const read = account.readDraft.getMockImplementation();
  if (!read) throw new Error("Missing draft fixture");
  const hold = deferred();
  account.readDraft.mockImplementation(async (...args) => {
    if (args[0].channelId === home && !args[0].rootId) await hold.promise;
    return read(...args);
  });
  network(false);
  try {
    fireEvent.click(back);
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("link", { name: "Second" }),
      ),
    );
    expect(
      screen.queryByRole("textbox", { name: "Message #Home…" }),
    ).toBeNull();
  } finally {
    await act(async () => hold.resolve());
  }
  await landed();
});
test.each([
  ["offline", false],
  ["slow", false],
  ["failure", false],
  ["offline", true],
  ["slow", true],
  ["failure", true],
] as const)(
  "channel link return shows saved history before verification (%s, cross-team %s)",
  async (mode, cross) => {
    const { account, source, back } = await follow(cross);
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
      if (cross) {
        expect((await account.readJoinedTeams())?.selectedTeam).toBe(winter);
        expect(account.selectSidebarChannel).toHaveBeenCalledWith(winter, home);
      }
      const windows = account.readChannelWindow.mock.calls.map(
        ([query]) => query,
      );
      expect(windows).toMatchObject([
        { channelId: home, kind: "around", postId: source.id },
      ]);
      const visited = () =>
        account.recordChannelVisit.mock.calls.some(([, id]) => id === home);
      expect(visited()).toBe(false);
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
      if (mode === "failure") expect(visited()).toBe(false);
      else await waitFor(() => expect(visited()).toBe(true));
      await landed();
    } finally {
      hold.resolve();
    }
  },
);
test("an offline miss overtaken by a committed save lands without retry", async () => {
  const { account, source, back } = await follow();
  account.readChannelWindow.mockImplementationOnce(async () => {
    account.notifyChannelHistoryChanged(home, undefined, [
      { ...source, kind: "save" },
    ]);
    return null;
  });
  network(false);
  fireEvent.click(back);
  await landed();
  expect(account.readChannelWindow).toHaveBeenCalledTimes(2);
  expect(account.readPostDestination).not.toHaveBeenCalled();
});
test.each([false, true])(
  "channel link return keeps the step on an offline miss and retries online (cross-team %s)",
  async (cross) => {
    const { account, back } = await follow(cross);
    account.readChannelWindow.mockResolvedValueOnce(null);
    network(false);
    fireEvent.click(back);
    await screen.findByText("Couldn’t go back: you’re offline");
    expect(observedReadingHistory().hasPrevious()).toBe(true);
    expect(account.readPostDestination).not.toHaveBeenCalled();
    expect(
      screen.getByText("Continue to the root").closest(".thread-feed"),
    ).toBeTruthy();
    if (cross)
      expect((await account.readJoinedTeams())?.selectedTeam).toBe(summer);
    network(true);
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    await landed();
  },
);
test.each([false, true])(
  "channel link return falls back to signed navigation on a missing window (cross-team %s)",
  async (cross) => {
    const { account, back } = await follow(cross);
    account.readChannelWindow.mockResolvedValueOnce(null);
    fireEvent.click(back);
    await landed();
    expect(account.readPostAnchor).toHaveBeenCalledTimes(1);
    expect(account.readPostDestination).toHaveBeenCalledTimes(1);
  },
);
test.each([false, true])(
  "channel link return refuses a channel the reader has left (cross-team %s)",
  async (cross) => {
    const { account, back } = await follow(cross);
    const read = account.readTeamSidebar.getMockImplementation();
    if (!read) throw new Error("Missing sidebar fixture");
    account.readTeamSidebar.mockImplementationOnce(async (team) => {
      expect(team).toBe(winter);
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
    if (cross)
      expect((await account.readJoinedTeams())?.selectedTeam).toBe(summer);
    expect(account.readChannelWindow).not.toHaveBeenCalled();
    expect(account.readPostDestination).not.toHaveBeenCalled();
    expect(observedReadingHistory().hasPrevious()).toBe(false);
  },
);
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
    if (mode === "disconnect") network(false);
    else
      act(() => {
        if (mode === "deleted")
          account.notifyChannelHistoryChanged(home, undefined, [
            { kind: "remove", id: source.id, channelId: home },
          ]);
        else
          account.notifyAccess(home, undefined, {
            kind: "unavailable",
            postId: source.id,
          });
      });
    await act(async () => hold.resolve());
    if (mode === "disconnect") await landed();
    else {
      await screen.findByText("Message unavailable");
      expect(observedReadingHistory().hasPrevious()).toBe(false);
      expect(screen.queryByRole("link", { name: "Second" })).toBeNull();
      expect(
        screen.getByText("Continue to the root").closest(".thread-feed"),
      ).toBeTruthy();
    }
    expect(account.readPostDestination).not.toHaveBeenCalled();
  },
);
test.each(["deleted", "edited", "replaced", "typing", "moved on"])(
  "channel link return reconciles a late check (%s)",
  async (mode) => {
    const { account, source, back } = await follow();
    const hold = deferred();
    const edit = mode !== "deleted" && mode !== "moved on";
    const updated = {
      ...source,
      editAt: 800,
      updateAt: 800,
      message:
        mode === "replaced"
          ? `[First](${href(reply.id)}) [Different](${href("y".repeat(26))})`
          : "New body",
    };
    let signal: AbortSignal | undefined;
    account.readPostAnchor.mockImplementationOnce(async (postId, active) => {
      signal = active;
      await hold.promise;
      return edit
        ? { postId, channelId: home, rootId: null, post: updated }
        : { postId, channelId: home, post: null, deleted: true as const };
    });
    fireEvent.click(back);
    await landed();
    await waitFor(() => expect(signal).toBeDefined());
    Object.defineProperty(
      screen.getByRole("link", { name: "Second" }).closest(".timeline-scroll"),
      "clientHeight",
      { value: 500 },
    );
    const draft = screen.getByRole("textbox", { name: "Message #Home…" });
    if (mode === "typing") act(() => draft.focus());
    if (edit)
      account.refreshChannelHistory.mockImplementationOnce(
        async (_, active) => {
          account.readChannelWindow.mockResolvedValue({
            posts: [updated],
            older: { kind: "end" },
            newer: { kind: "end" },
            firstInaccessiblePostTime: 0,
          });
          account.notifyChannelHistoryChanged(home, active, [
            { kind: "save", ...updated },
          ]);
          return { kind: "applied" };
        },
      );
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
    } else if (edit) {
      const row = (
        await screen.findByText(
          mode === "replaced" ? "Different" : updated.message,
        )
      ).closest("article");
      expect(document.activeElement).toBe(mode === "typing" ? draft : row);
      const notice = "The link is gone because the message was edited";
      expect(Boolean(screen.queryByText(notice))).toBe(mode !== "typing");
    } else {
      expect(screen.queryByText("Message unavailable")).toBeNull();
      await screen.findByRole("textbox", { name: "Message #Design…" });
    }
  },
);

test.each([false, true])(
  "channel link return drops the restored view after signed departure (cross-team %s)",
  async (cross) => {
    const { account, back } = await follow(cross);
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
  },
);
// Membership is checked before selection. The directory is read again after acceptance.
function afterSelection(
  { readJoinedTeams }: ReturnType<typeof publishedConversation>["account"],
  change: () => void,
) {
  const read = readJoinedTeams.getMockImplementation();
  if (!read) throw new Error("Missing team directory");
  readJoinedTeams
    .mockImplementationOnce(read)
    .mockImplementationOnce((...args) => {
      change();
      return read(...args);
    });
}
test("channel link return rejects a deletion after selection before the timeline subscribes", async () => {
  const { account, source, back } = await follow();
  let deleted = false;
  afterSelection(account, () => {
    deleted = true;
    account.readChannelWindow.mockResolvedValue(null);
    account.notifyChannelHistoryChanged(home, undefined, [
      { kind: "remove", channelId: home, id: source.id },
    ]);
  });
  network(false);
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
});

test.each([
  "neighbor removed",
  "source edited",
  "already edited",
  "older history restricted",
  "reaction",
])("channel return reflects local history changes (%s)", async (mode) => {
  const { account, source, back } = await follow();
  if (mode === "already edited") source.message = "Corrected in local history";
  const neighbor = { ...source, id: "n".repeat(26), message: "Neighbor" };
  const page = {
    older: { kind: "end" },
    newer: { kind: "end" },
    firstInaccessiblePostTime: 0,
  } as const;
  account.readChannelWindow.mockResolvedValueOnce({
    ...page,
    posts: mode === "already edited" ? [source] : [{ ...source }, neighbor],
  });
  afterSelection(account, () => {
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
      account.notifyAccess(home, undefined, { kind: "cutoff", time });
    } else if (mode === "source edited") {
      source.message = "Corrected during return";
      account.notifyChannelHistoryChanged(home, undefined, [
        { ...source, kind: "save" },
      ]);
    }
  });
  network(false);
  fireEvent.click(back);
  if (!mode.endsWith("edited")) await landed();
  else {
    await screen.findByText("The link is gone because the message was edited");
    expect(document.activeElement).toBe(
      screen.getByText(source.message).closest("article"),
    );
  }
  if (mode === "reaction")
    expect(screen.getByLabelText(/^Reaction eyes, 1/)).toBeTruthy();
  expect(observedReadingHistory().hasPrevious()).toBe(false);
  expect(screen.queryByText(neighbor.message)).toBeNull();
  expect(account.readPostDestination).not.toHaveBeenCalled();
});

test.each([true, false])(
  "signed latest releases the visit after a saved return (initially online %s)",
  async (online) => {
    const { account, source, back } = await follow();
    const hold = deferred();
    const read = account.readPostDestination.getMockImplementation();
    if (!read) throw new Error("Missing destination fixture");
    account.readPostDestination.mockImplementationOnce(async (...args) => {
      await hold.promise;
      return read(...args);
    });
    const latest = {
      ...source,
      id: "x".repeat(26),
      message: "New arrival",
      createAt: source.createAt + 1,
    };
    account.readChannelWindow.mockImplementation(async (q) => ({
      posts:
        q.kind === "latest"
          ? [latest]
          : q.kind === "around" && q.newer === 1
            ? [latest, source]
            : [source],
      older: { kind: "end" },
      newer:
        q.kind === "latest"
          ? { kind: "end" }
          : { kind: "more", postId: source.id },
      firstInaccessiblePostTime: 0,
    }));
    if (!online) network(false);
    try {
      fireEvent.click(back);
      await landed();
      fireEvent.click(
        await screen.findByRole("button", {
          name: online
            ? "Jump to latest message"
            : "Jump to last saved message",
        }),
      );
      await screen.findByText(latest.message);
      if (!online) {
        expect(
          account.recordChannelVisit.mock.calls.some(([, id]) => id === home),
        ).toBe(false);
        account.refreshChannelHistory.mockClear();
        network(true);
        await waitFor(() =>
          expect(account.refreshChannelHistory).toHaveBeenCalledWith(
            expect.objectContaining({ kind: "latest", channelId: home }),
            expect.anything(),
          ),
        );
      }
      await waitFor(() =>
        expect(account.recordChannelVisit).toHaveBeenCalledWith(
          expect.anything(),
          home,
        ),
      );
    } finally {
      hold.resolve();
    }
  },
);

test.each(["before read", "before selection"])(
  "return stops when the reader leaves the team %s",
  async (when) => {
    const { account, back } = await follow(true);
    const directory = await account.readJoinedTeams();
    if (!directory) throw new Error("Missing team directory");
    if (when === "before selection")
      account.readJoinedTeams.mockResolvedValueOnce(directory);
    account.readJoinedTeams.mockResolvedValue({
      ...directory,
      teams: directory.teams.filter((t) => t.id !== winter),
    });
    network(false);
    fireEvent.click(back);
    await screen.findByText("Message unavailable");
    expect(account.readChannelWindow).toHaveBeenCalledTimes(
      when === "before read" ? 0 : 1,
    );
    expect(account.selectJoinedTeam).not.toHaveBeenCalledWith(winter);
    expect(observedReadingHistory().hasPrevious()).toBe(false);
    expect(
      screen.getByText("Continue to the root").closest(".thread-feed"),
    ).toBeTruthy();
  },
);
test("losing the source during a cross-team return rolls back the team and sidebar", async () => {
  const { account, source, back } = await follow(true);
  const select = account.selectJoinedTeam.getMockImplementation();
  if (!select) throw new Error("Missing team selection");
  const hold = deferred();
  const written = vi.fn();
  account.selectJoinedTeam.mockImplementationOnce(async (team) => {
    const accepted = await select(team);
    written(team);
    await hold.promise;
    return accepted;
  });
  network(false);
  try {
    fireEvent.click(back);
    await waitFor(() => expect(written).toHaveBeenCalledWith(winter));
    act(() =>
      account.notifyChannelHistoryChanged(home, undefined, [
        { kind: "remove", id: source.id, channelId: home },
      ]),
    );
    await act(async () => hold.resolve());
    await screen.findByText("Message unavailable");
    await waitFor(() =>
      expect(account.replaceSidebarSelection).toHaveBeenCalledWith(
        winter,
        expect.any(String),
        expect.anything(),
        "restorePrevious",
      ),
    );
    expect((await account.readJoinedTeams())?.selectedTeam).toBe(summer);
    expect(screen.queryByRole("link", { name: "Second" })).toBeNull();
    expect(observedReadingHistory().hasPrevious()).toBe(false);
  } finally {
    hold.resolve();
  }
});

test("an unreadable directory keeps a cross-team link retryable without switching teams", async () => {
  const { account, back } = await follow(true);
  network(false);
  account.readJoinedTeams.mockResolvedValueOnce(null);
  fireEvent.click(back);
  await screen.findByText("Couldn’t go back");
  expect(observedReadingHistory().hasPrevious()).toBe(true);
  expect(account.readChannelWindow).not.toHaveBeenCalled();
  expect((await account.readJoinedTeams())?.selectedTeam).toBe(summer);
  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
  await landed();
});

test.each(["removed", "present", "missing"] as const)(
  "a rejected team switch checks the latest source sidebar (%s)",
  async (change) => {
    const { account, back } = await follow(true);
    const sidebar = await account.readTeamSidebar(winter);
    if (!sidebar) throw new Error("Missing sidebar fixture");
    account.selectSidebarChannel.mockImplementationOnce(async () => {
      account.readTeamSidebar.mockResolvedValueOnce(
        change === "missing"
          ? null
          : change === "present"
            ? sidebar
            : {
                ...sidebar,
                data: {
                  ...sidebar.data,
                  channels: sidebar.data.channels.filter((c) => c.id !== home),
                },
              },
      );
      return null;
    });
    network(false);
    fireEvent.click(back);
    const lost = change === "removed";
    await screen.findByText(lost ? "Message unavailable" : "Couldn’t go back");
    expect(observedReadingHistory().hasPrevious()).toBe(!lost);
    expect((await account.readJoinedTeams())?.selectedTeam).toBe(summer);
    expect(screen.queryByRole("link", { name: "Second" })).toBeNull();
    if (!lost) {
      fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
      await landed();
    }
  },
);

test("a stale mounted roster cannot discard a saved return to a rejoined team", async () => {
  const { account, back } = await follow(true);
  const read = account.readJoinedTeams.getMockImplementation();
  if (!read) throw new Error("Missing team directory");
  const directory = await read();
  if (!directory) throw new Error("Missing teams");
  network(false);
  account.readJoinedTeams.mockResolvedValue({
    ...directory,
    teams: directory.teams.filter((t) => t.id !== winter),
  });
  account.readJoinedTeams.mockClear();
  await act(async () => network(true));
  await waitFor(() => expect(account.readJoinedTeams).toHaveBeenCalled());
  network(false);
  account.readJoinedTeams.mockImplementation(read);
  fireEvent.click(back);
  await landed();
  expect((await account.readJoinedTeams())?.selectedTeam).toBe(winter);
});

test.each(["online", "offline", "left", "unpublished"] as const)(
  "cross-team Back recovers a missing sidebar after rejoining (%s)",
  async (mode) => {
    const { account, back } = await follow(true);
    const read = account.readTeamSidebar.getMockImplementation();
    if (!read) throw new Error("Missing sidebar fixture");
    let published = false;
    account.readTeamSidebar.mockImplementation(async (team) => {
      if (team !== winter) return read(team);
      if (!published || mode === "unpublished") return null;
      const sidebar = await read(team);
      if (!sidebar || mode !== "left") return sidebar;
      return {
        ...sidebar,
        data: {
          ...sidebar.data,
          channels: sidebar.data.channels.filter((row) => row.id !== home),
        },
      };
    });
    account.refreshTeamSidebar.mockClear().mockImplementation(async (team) => {
      if (team === winter) published = true;
      return true;
    });
    if (mode === "offline") network(false);
    fireEvent.click(back);
    if (mode === "offline") {
      await screen.findByText("Couldn’t go back: you’re offline");
      expect(account.readPostDestination).not.toHaveBeenCalled();
      expect(published).toBe(false);
      expect((await account.readJoinedTeams())?.selectedTeam).toBe(summer);
      expect(observedReadingHistory().hasPrevious()).toBe(true);
      network(true);
      fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    }
    if (mode === "left" || mode === "unpublished") {
      await screen.findByText(
        mode === "left" ? "Message unavailable" : "Couldn’t go back",
      );
      expect(observedReadingHistory().hasPrevious()).toBe(
        mode === "unpublished",
      );
      expect((await account.readJoinedTeams())?.selectedTeam).toBe(summer);
      expect(account.readChannelWindow).not.toHaveBeenCalled();
    } else await landed();
    expect(published).toBe(true);
    expect(account.readPostDestination).toHaveBeenCalledTimes(1);
  },
);

test.each([
  "removed",
  "missing",
  "storage",
  "departed",
  "deselected",
  "directory error",
] as const)("access changes during the team write (%s)", async (change) => {
  const { account, back } = await follow(true);
  const select = account.selectJoinedTeam.getMockImplementation();
  const sidebar = await account.readTeamSidebar(winter);
  if (!sidebar || !select) throw new Error("Missing team fixture");
  account.selectJoinedTeam.mockImplementationOnce(async (team) => {
    const accepted = await select(team);
    if (change === "departed") {
      const read = account.readJoinedTeams.getMockImplementation();
      if (!read) throw Error("Missing team directory");
      account.readJoinedTeams.mockImplementation(async () => {
        const saved = await read();
        if (!saved) return null;
        return {
          teams: saved.teams.filter((t) => t.id !== winter),
          selectedTeam:
            saved.selectedTeam === winter ? null : saved.selectedTeam,
        };
      });
    } else if (change === "deselected") {
      await select(summer);
    } else if (change === "directory error") {
      account.readJoinedTeams.mockRejectedValueOnce(Error("Read failed"));
    } else if (change === "storage")
      account.readTeamSidebar.mockRejectedValueOnce(Error("Read failed"));
    else
      account.readTeamSidebar.mockResolvedValueOnce(
        change === "missing"
          ? null
          : {
              ...sidebar,
              selectedChannel: null,
              data: {
                ...sidebar.data,
                channels: sidebar.data.channels.filter((c) => c.id !== home),
              },
            },
      );
    return accepted;
  });
  network(false);
  fireEvent.click(back);
  const lost = change === "removed" || change === "departed";
  await screen.findByText(lost ? "Message unavailable" : "Couldn’t go back");
  expect(account.readTeamSidebar).toHaveBeenCalledWith(winter, {
    requireSelected: true,
  });
  expect(observedReadingHistory().hasPrevious()).toBe(!lost);
  expect((await account.readJoinedTeams())?.selectedTeam).toBe(summer);
  expect(account.replaceSidebarSelection).toHaveBeenCalledWith(
    winter,
    expect.any(String),
    expect.anything(),
    "restorePrevious",
  );
  expect(screen.queryByRole("link", { name: "Second" })).toBeNull();
  if (!lost) {
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    await landed();
  }
});

test.each([true, false])(
  "a reconnect cannot publish an unverified team (accept %s)",
  async (accept) => {
    const { account, back } = await follow(true);
    const select = account.selectJoinedTeam.getMockImplementation();
    const read = account.readTeamSidebar.getMockImplementation();
    if (!select || !read) throw new Error("Missing team fixture");
    const started = deferred();
    const held = deferred();
    account.selectJoinedTeam.mockImplementationOnce(async (team) => {
      const written = await select(team);
      account.readTeamSidebar.mockImplementationOnce(async (id) => {
        started.resolve();
        await held.promise;
        return accept ? read(id) : null;
      });
      return written;
    });
    network(false);
    try {
      fireEvent.click(back);
      await started.promise;
      account.refreshJoinedTeams.mockClear();
      await act(async () => network(true));
      await waitFor(() =>
        expect(account.refreshJoinedTeams).toHaveBeenCalled(),
      );
      await act(async () => {});
      expect(screen.queryByRole("link", { name: "Second" })).toBeNull();
      expect(
        screen.getByText("Continue to the root").closest(".thread-feed"),
      ).toBeTruthy();
    } finally {
      await act(async () => held.resolve());
    }
    if (!accept) {
      await screen.findByText("Couldn’t go back");
      expect((await account.readJoinedTeams())?.selectedTeam).toBe(summer);
      expect(screen.queryByRole("link", { name: "Second" })).toBeNull();
      expect(observedReadingHistory().hasPrevious()).toBe(true);
      fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    }
    await landed();
  },
);

test.each(["D", "G"] as const)(
  "the final %s visibility decision belongs to the selected sidebar",
  async (kind) => {
    const { account, back } = await follow(true);
    const select = account.selectJoinedTeam.getMockImplementation();
    const sidebar = await account.readTeamSidebar(winter);
    if (!select || !sidebar) throw Error("Missing team");
    account.selectJoinedTeam.mockImplementationOnce(async (team) => {
      const written = await select(team);
      account.readTeamSidebar.mockResolvedValueOnce({
        ...sidebar,
        data: {
          ...sidebar.data,
          channels: sidebar.data.channels.map((room) =>
            room.id === home ? { ...room, kind } : room,
          ),
        },
        selectionSettings: {
          server: null,
          preferences: null,
          conversationVisibility: {
            directShown: {},
            groupShown: { [home]: false },
            viewTimes: {},
          },
        },
      });
      account.readWorkspaceSettings.mockClear();
      return written;
    });
    network(false);
    fireEvent.click(back);
    await screen.findByText("Message unavailable");
    expect(account.readWorkspaceSettings).not.toHaveBeenCalled();
    expect((await account.readJoinedTeams())?.selectedTeam).toBe(summer);
    expect(observedReadingHistory().hasPrevious()).toBe(false);
  },
);

test.skipIf(targetPlatform !== "ios").each([750, 1180])(
  "a short %ipx window keeps the focused permalink command and thread return",
  async (size) => {
    const collapse = simulateBarCollapse();
    const width = vi
      .spyOn(HTMLElement.prototype, "clientWidth", "get")
      .mockReturnValue(size);
    onTestFinished(() => {
      width.mockRestore();
      vi.unstubAllGlobals();
    });
    const { back } = await follow();
    expect(back.closest(".channels-bar")).toBeTruthy();
    const command = () => screen.getByRole("button", { name: /^Back to link/ });
    collapse(true);
    expect(command().closest(".channels-pane-head")).toBeTruthy();
    act(() => command().focus());
    collapse(false);
    expect(command().closest(".channels-bar")).toBeTruthy();
    expect(document.activeElement).toBe(command());
    collapse(true);
    expect(document.activeElement).toBe(command());
    if (size === 750) {
      const local = screen.getByRole("button", { name: "Back to channel" });
      expect(local.closest(".channels-thread-head")).toBeTruthy();
      fireEvent.click(local);
      await waitFor(() => expect(local.isConnected).toBe(false));
      expect(command().closest(".channels-conversation")).toBeTruthy();
    }
    fireEvent.click(command());
    await landed();
  },
);
