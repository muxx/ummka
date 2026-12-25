import {
  boot,
  deferred,
  href,
  nativeBack,
  observedReadingHistory,
  openSyntheticDesign,
  publishedConversation,
  waitForPublishedReceipt,
} from "./system-post-app.test-utils.ts";

// Install the native mocks before importing the application.

import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { expect, test, vi } from "vitest";
import {
  isAndroid,
  isDesktop,
  isMobile,
  usesCommandKey,
} from "../build-platform.ts";
import { useMessageNavigation } from "../entry/use-message-navigation.tsx";
import {
  design,
  home,
  other,
  reply as response,
  root,
  search,
  winter,
} from "./navigation-app.test-utils.tsx";
import {
  resizeWorkspace,
  workspaceCommandModifier,
} from "./workspace-dom.test-utils.ts";
import { inboxItem } from "./workspace-thread.test-utils.ts";

vi.mock("../entry/use-message-navigation.tsx", { spy: true });

function command() {
  const result = vi.mocked(useMessageNavigation).mock.results.at(-1);
  if (result?.type !== "return" || !result.value.navigation.readingReturn)
    throw Error("No window navigation");
  return result.value.navigation.readingReturn;
}
async function back() {
  await act(async () => command().back(true));
}
async function openDesign() {
  await openSyntheticDesign();
  await waitFor(() => expect(command().visit?.channelId).toBe(home));
}
async function clickButton(name: string | RegExp) {
  fireEvent.click(await screen.findByRole("button", { name }));
}
async function room(name: string) {
  const button = () =>
    screen.queryByRole("button", { name: new RegExp(`^(# )?${name}$`) });
  if (isMobile && !button())
    await clickButton(isAndroid ? "Open channels" : "Channels");
  const choice = button();
  if (!choice) throw Error(`Missing ${name}`);
  fireEvent.click(choice);
  await screen.findByRole("textbox", { name: `Message #${name}…` });
}

test("visits to the same channel keep distinct positions and Back does not add another step", async () => {
  const { account } = boot();
  await openSyntheticDesign();
  await screen.findByRole("textbox", { name: "Message #Design…" });
  const pane = () =>
    document.querySelector<HTMLElement>(
      ".channels-conversation .timeline-scroll",
    );
  await waitFor(() => expect(pane()).toBeTruthy());
  const scroll = (top: number) => {
    const feed = pane();
    if (!feed) throw Error("No feed");
    feed.scrollTop = top;
  };
  scroll(120);
  await room("Home");
  await waitFor(() => expect(command().visit?.channelId).toBe(design));
  expect(command().visit?.reading?.top).toBe(120);
  await room("Design");
  await waitFor(() => expect(command().visit?.channelId).toBe(home));
  scroll(240);
  await room("Third channel");
  await waitFor(() => expect(command().visit?.reading?.top).toBe(240));
  await back();
  expect((await account.readTeamSidebar(winter))?.selectedChannel).toBe(design);
  expect(command().visit?.channelId).toBe(home);
  await back();
  expect((await account.readTeamSidebar(winter))?.selectedChannel).toBe(home);
  expect(command().visit?.reading?.top).toBe(120);
  await back();
  expect((await account.readTeamSidebar(winter))?.selectedChannel).toBe(design);
});

test("a manual switch above a published link restores the destination before the exact link", async () => {
  const { account } = publishedConversation(`[Open post](${href(root.id)})`);
  await openSyntheticDesign();
  fireEvent.click(await screen.findByRole("link", { name: "Open post" }));
  await waitForPublishedReceipt(root.id);
  await room("Third channel");
  await waitFor(() => expect(command().visit?.focusId).toBe(root.id));
  expect(command().previous).toBeUndefined();
  await back();
  await screen.findByRole("textbox", { name: "Message #Design…" });
  expect(command().previous?.link.href).toBe(href(root.id));
  await back();
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("link", { name: "Open post" }),
    ),
  );
  expect(account.selectSidebarChannel).toHaveBeenCalledWith(winter, other);
});

test("a rejected write leaves the same step available for retry", async () => {
  const { account } = boot();
  await openDesign();
  await room("Home");
  await waitFor(() => expect(command().visit?.channelId).toBe(design));
  const before = observedReadingHistory().currentPlace();
  account.selectSidebarChannel.mockResolvedValueOnce(null);
  await back();
  expect(command().notice).toBe("failed");
  expect(observedReadingHistory().currentPlace()).toBe(before);
  await back();
  expect((await account.readTeamSidebar(winter))?.selectedChannel).toBe(design);
  expect(command().notice).toBeUndefined();
});

test("returning across teams restores the original channel and leaves the previous visit", async () => {
  const { account } = boot();
  await openSyntheticDesign();
  await screen.findByRole("textbox", { name: "Message #Design…" });
  await switchTeam();
  await waitFor(() => expect(command().visit?.channelId).toBe(design));
  await back();
  await screen.findByRole("textbox", { name: "Message #Design…" });
  expect((await account.readJoinedTeams())?.selectedTeam).toBe(winter);
  expect(command().visit?.channelId).toBe(home);
});

test("a removed channel is skipped without selecting it", async () => {
  const { account } = boot();
  await openDesign();
  await room("Home");
  await room("Third channel");
  await waitFor(() => expect(command().visit?.channelId).toBe(home));
  const sidebar = await account.readTeamSidebar(winter);
  if (!sidebar) throw Error("No sidebar");
  account.readTeamSidebar.mockResolvedValueOnce({
    ...sidebar,
    data: {
      ...sidebar.data,
      channels: sidebar.data.channels.filter((row) => row.id !== home),
    },
  });
  account.selectSidebarChannel.mockClear();
  await back();
  expect(account.selectSidebarChannel.mock.calls).toEqual([[winter, design]]);
  expect(command().notice).toBe("skipped");
});

test("a new choice interrupts an in-flight return", async () => {
  const { account } = boot();
  await openDesign();
  await room("Home");
  await waitFor(() => expect(command().visit?.channelId).toBe(design));
  const sidebar = await account.readTeamSidebar(winter);
  const pending = deferred();
  account.readTeamSidebar.mockReturnValueOnce(
    pending.promise.then(() => sidebar),
  );
  act(() => {
    command().back(true);
  });
  await waitFor(() => expect(command().notice).toBe("busy"));
  await room("Third channel");
  await act(async () => pending.resolve());
  await waitFor(() => expect(command().visit?.channelId).toBe(home));
  expect((await account.readTeamSidebar(winter))?.selectedChannel).toBe(other);
});

test("a rejected ordinary channel selection does not add a visit", async () => {
  const { account } = boot();
  await openDesign();
  const before = command().visit;
  account.selectSidebarChannel.mockResolvedValueOnce(null);
  if (isMobile) await clickButton(isAndroid ? "Open channels" : "Channels");
  await clickButton(/^(# )?Third channel$/);
  await waitFor(() =>
    expect(account.selectSidebarChannel).toHaveBeenCalledWith(winter, other),
  );
  expect(command().visit).toBe(before);
});

test("the header returns one step, keeps Escape local and keeps the channels list reachable", async () => {
  resizeWorkspace(isAndroid ? 390 : 1180);
  boot();
  await openSyntheticDesign();
  await screen.findByRole("textbox", { name: "Message #Design…" });
  const button = await screen.findByRole("button", { name: /^Back: .*Home/ });
  expect(button.getAttribute("data-tooltip")).toBe(
    isAndroid ? null : usesCommandKey ? "Back · ⌘ [" : "Back · Alt ←",
  );
  if (isAndroid)
    expect(screen.getByRole("button", { name: "Open channels" })).toBeTruthy();
  fireEvent.keyDown(window, { key: "Escape" });
  expect(command().visit?.channelId).toBe(home);
  fireEvent.click(button);
  await screen.findByRole("textbox", { name: "Message #Home…" });
  await waitFor(() => expect(command().visit).toBeUndefined());
  if (isAndroid) {
    expect(screen.queryByRole("button", { name: /^Back:/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Channels" })).toBeTruthy();
  } else
    expect(screen.getByRole("button", { name: "Back" })).toHaveProperty(
      "disabled",
      true,
    );
});

test.skipIf(!isAndroid && !isDesktop)(
  "keyboard, mouse and system Back share the accepted step",
  async () => {
    boot();
    await openSyntheticDesign();
    await waitFor(() => expect(command().visit?.channelId).toBe(home));
    await room("Third channel");
    await waitFor(() => expect(command().visit?.channelId).toBe(design));
    const key = usesCommandKey
      ? { metaKey: true, key: "х", code: "BracketLeft" }
      : { altKey: true, key: "ArrowLeft" };
    fireEvent.keyDown(window, { ...key, isComposing: true });
    fireEvent.keyDown(window, { ...key, repeat: true });
    fireEvent.keyDown(window, { ...key, shiftKey: true });
    expect(command().notice).toBeUndefined();
    if (isAndroid) act(() => nativeBack?.());
    else fireEvent.keyDown(window, key);
    await screen.findByRole("textbox", { name: "Message #Design…" });
    await waitFor(() => expect(command().visit?.channelId).toBe(home));
    if (isAndroid) act(() => nativeBack?.());
    else fireEvent.mouseUp(window, { button: 3 });
    await screen.findByRole("textbox", { name: "Message #Home…" });
    expect(command().visit).toBeUndefined();
  },
);

test("returning to a channel reopens Files at its original level and closing it removes that step", async () => {
  resizeWorkspace(1180);
  boot();
  await openSyntheticDesign();
  await screen.findByRole("textbox", { name: "Message #Design…" });
  await clickButton("Channel info");
  await clickButton("Channel files");
  await screen.findByRole("complementary", { name: "Channel files" });
  await room("Third channel");
  await waitFor(() => expect(command().visit?.channelId).toBe(design));
  await clickButton("Back: Channel files · # Design");
  await screen.findByRole("complementary", { name: "Channel files" });
  fireEvent.keyDown(window, { key: "Escape" });
  await screen.findByRole("complementary", { name: "About this channel" });
  fireEvent.keyDown(window, { key: "Escape" });
  expect(command().visit?.channelId).toBe(home);
});

test.each(["back", "toggle", "escape"])(
  "closing Saved over channel info via %s",
  async (action) => {
    resizeWorkspace(1180);
    boot();
    await openSyntheticDesign();
    await screen.findByRole("textbox", { name: "Message #Design…" });
    await clickButton("Channel info");
    await screen.findByRole("complementary", { name: "About this channel" });
    await clickButton("Saved messages");
    await screen.findByRole("complementary", { name: "Saved messages" });
    await waitFor(() => expect(command().visit?.coveredBy).toBe("saved"));
    if (action === "back") {
      await back();
      await screen.findByRole("complementary", { name: "About this channel" });
      expect(command().visit?.coveredBy).toBe("info");
      await back();
    } else if (action === "toggle")
      fireEvent.click(screen.getByRole("button", { name: "Saved messages" }));
    else fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(command().visit?.channelId).toBe(home));
  },
);

async function switchTeam() {
  if (isMobile && !screen.queryByRole("button", { name: /Team menu, Winter/i }))
    await clickButton(isAndroid ? "Open channels" : "Channels");
  await clickButton(/Team menu, Winter/i);
  await clickButton("Teams and servers");
  await clickButton("Summer");
}

test.each(["Home", "Third channel"])(
  "a pending channel cannot replace the last accepted visit when choosing %s",
  async (destination) => {
    resizeWorkspace(1180);
    const { account } = boot();
    await openDesign();
    const pending = deferred();
    account.selectSidebarChannel.mockImplementationOnce(async () => {
      await pending.promise;
      return null;
    });
    await room("Home");
    await room(destination);
    await act(async () => pending.resolve());
    await waitFor(() => expect(command().visit?.channelId).toBe(design));
    await back();
    expect((await account.readTeamSidebar(winter))?.selectedChannel).toBe(
      design,
    );
  },
);

test("a pasted permalink keeps its source", async () => {
  resizeWorkspace(1180);
  publishedConversation("Source");
  await openDesign();
  await room("Home");
  await clickButton("Find a channel");
  fireEvent.change(await screen.findByRole("combobox"), {
    target: { value: href(root.id) },
  });
  fireEvent.click(await screen.findByRole("option", { name: "Go to message" }));
  await waitForPublishedReceipt(root.id);
  expect(command().visit?.channelId).toBe(home);
});

test("a closed group is skipped even though its membership remains", async () => {
  const { account } = boot();
  await openDesign();
  await room("Third channel");
  const sidebar = await account.readTeamSidebar(winter);
  if (!sidebar) throw Error("No sidebar");
  account.readTeamSidebar.mockResolvedValueOnce({
    ...sidebar,
    data: {
      ...sidebar.data,
      channels: sidebar.data.channels.map((room) =>
        room.id === design ? { ...room, kind: "G" } : room,
      ),
    },
  });
  account.selectSidebarChannel.mockClear();
  await back();
  expect(account.selectSidebarChannel.mock.calls).toEqual([[winter, home]]);
});

test("the selected discussion survives a team change and closing it retains earlier channel visits", async () => {
  resizeWorkspace(1180);
  const { account } = publishedConversation("Source");
  account.readFollowedThreads.mockResolvedValue({
    items: [inboxItem(root)],
    nextBefore: null,
  });
  await openDesign();
  await clickButton(/^Threads/);
  await clickButton(/Published root/);
  const reply = { name: "Reply in thread…" };
  await screen.findByRole("textbox", reply);
  fireEvent.click(await screen.findByRole("tab", { name: /^Unread/ }));
  const list = await screen.findByRole("tabpanel");
  list.scrollTop = 175;
  await switchTeam();
  await waitFor(() => expect(command().visit?.inbox?.list.tab).toBe("unread"));
  expect(command().visit?.inbox?.list.position.top).toBe(175);
  await back();
  await screen.findByRole("textbox", reply);
  fireEvent.keyDown(window, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("textbox", reply)).toBeNull());
  expect(command().visit?.coveredBy).toBe("inbox");
  await back();
  expect(command().visit?.channelId).toBe(home);
});

test.each(["channel", "team"])(
  "a visit owns the open thread's reading position across a %s switch",
  async (via) => {
    resizeWorkspace(1180);
    publishedConversation("Source");
    await openSyntheticDesign();
    const row = (await screen.findByText(root.message)).closest<HTMLElement>(
      "[data-post-id]",
    );
    if (!row) throw Error("No root");
    fireEvent.click(within(row).getByRole("button", { name: /Open thread/ }));
    await screen.findByRole("link", { name: "Continue to the root" });
    await screen.findByRole("textbox", { name: "Reply in thread…" });
    const feed = document.querySelector<HTMLElement>(".thread-feed");
    if (!feed) throw Error("Missing feed");
    Object.defineProperties(feed, {
      clientHeight: { value: 100 },
      scrollHeight: { value: 900 },
    });
    feed.scrollTop = 185;
    fireEvent.scroll(feed);
    screen.getByRole("textbox", { name: "Reply in thread…" }).focus();
    if (via === "team") await switchTeam();
    else await room("Third channel");
    await waitFor(() => expect(command().visit?.rootId).toBe(root.id));
    expect(command().visit?.thread?.place.top).toBe(185);
    expect(command().visit?.thread?.place.focus).toEqual({ kind: "editor" });
    await back();
    const editor = await screen.findByRole("textbox", {
      name: "Reply in thread…",
    });
    await waitFor(() => expect(document.activeElement).toBe(editor));
    expect(command().visit?.coveredBy).toBe("thread");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(command().visit?.channelId).toBe(home);
  },
);

test("opening a compact channel list captures anchors before the conversation is hidden", async () => {
  resizeWorkspace(400);
  publishedConversation("Source");
  await openSyntheticDesign();
  const post = (await screen.findByText(root.message)).closest<HTMLElement>(
    "[data-post-id]",
  );
  const feed = post?.closest<HTMLElement>(".timeline-scroll");
  if (!post || !feed) throw Error("No timeline");
  Object.defineProperties(feed, {
    clientHeight: { value: 200 },
    scrollHeight: { value: 800 },
  });
  feed.getBoundingClientRect = () => new DOMRect(0, 0, 320, 200);
  post.getBoundingClientRect = () => new DOMRect(0, 15, 320, 42);
  await clickButton(isAndroid ? "Open channels" : "Channels");
  feed.getBoundingClientRect = () => new DOMRect();
  await room("Home");
  await waitFor(() =>
    expect(command().visit?.reading?.anchors).toContainEqual({
      id: root.id,
      offset: 15,
      published: true,
    }),
  );
});

test("leaving a pending Back for Saved rolls back the late channel write", async () => {
  resizeWorkspace(1180);
  const { account } = boot();
  await openDesign();
  const pending = deferred();
  const select = account.selectSidebarChannel.getMockImplementation();
  if (!select) throw Error("Missing picker");
  account.selectSidebarChannel.mockImplementationOnce(async (...args) => {
    await pending.promise;
    return select(...args);
  });
  act(() => {
    command().back(true);
  });
  await waitFor(() =>
    expect(account.selectSidebarChannel).toHaveBeenCalledWith(winter, home),
  );
  await clickButton("Saved messages");
  await act(async () => pending.resolve());
  await waitFor(() =>
    expect(account.replaceSidebarSelection).toHaveBeenCalled(),
  );
  expect((await account.readTeamSidebar(winter))?.selectedChannel).toBe(design);
  await back();
  expect(command().visit?.channelId).toBe(home);
});

test("an empty Unread list survives a team switch", async () => {
  resizeWorkspace(1180);
  boot();
  await openDesign();
  await clickButton(/^Threads/);
  const tab = { name: /^Unread/ };
  fireEvent.click(await screen.findByRole("tab", tab));
  await switchTeam();
  await waitFor(() => expect(command().visit?.inbox?.list.tab).toBe("unread"));
  await back();
  await screen.findByRole("tab", { ...tab, selected: true });
});

test("a reply receives focus after the restored thread has loaded", async () => {
  resizeWorkspace(1180);
  const { account } = publishedConversation(
    `[Open reply](${href(response.id)})`,
  );
  await openSyntheticDesign();
  fireEvent.click(await screen.findByRole("link", { name: "Open reply" }));
  await waitForPublishedReceipt(response.id);
  await room("Third channel");
  const pending = deferred();
  const read = account.readThreadWindow.getMockImplementation();
  if (!read) throw Error("Missing reader");
  account.readThreadWindow.mockImplementationOnce(async (...args) => {
    await pending.promise;
    return read(...args);
  });
  await back();
  await screen.findByRole("textbox", { name: "Message #Design…" });
  await act(async () => pending.resolve());
  await waitForPublishedReceipt(response.id);
});

test("Channel info hands focus between the window arrow and its compact Back", async () => {
  const resize = resizeWorkspace(1180);
  boot();
  await openDesign();
  await clickButton("Channel info");
  const panel = await screen.findByRole("complementary", {
    name: "About this channel",
  });
  const label = { name: "Back: # Design" };
  screen.getByRole("button", label).focus();
  resize(400);
  const local = within(panel).getByRole("button", {
    name: "Back to conversation",
  });
  await waitFor(() => expect(document.activeElement === local).toBe(true));
  resize(1180);
  const arrow = await screen.findByRole("button", label);
  await waitFor(() => expect(document.activeElement === arrow).toBe(true));
  fireEvent.click(arrow);
  await screen.findByRole("button", { name: "Back: # Home" });
});

test("Back from Threads waits for Channel info to mount again", async () => {
  resizeWorkspace(1180);
  boot();
  await openDesign();
  await clickButton("Channel info");
  await clickButton(/^Threads/);
  await screen.findByRole("tab", { name: /^Unread/ });
  await clickButton("Back: Channel info · # Design");
  await screen.findByRole("complementary", { name: "About this channel" });
  await clickButton("Back: # Design");
  expect(command().visit?.channelId).toBe(home);
  expect(
    screen.getByRole("textbox", { name: "Message #Design…" }),
  ).toBeTruthy();
});

test("opening info over a restored channel cancels a late Back", async () => {
  resizeWorkspace(1180);
  const { account } = boot();
  await openDesign();
  await room("Third channel");
  await waitFor(() => expect(command().visit?.channelId).toBe(design));
  await back();
  await screen.findByRole("textbox", { name: "Message #Design…" });
  const pending = deferred();
  const select = account.selectSidebarChannel.getMockImplementation();
  if (!select) throw Error("Missing picker");
  account.selectSidebarChannel
    .mockClear()
    .mockImplementationOnce(async (...args) => {
      await pending.promise;
      return select(...args);
    });
  act(() => {
    command().back(true);
  });
  await waitFor(() =>
    expect(account.selectSidebarChannel).toHaveBeenCalledWith(winter, home),
  );
  await clickButton("Channel info");
  await act(async () => pending.resolve());
  await waitFor(() =>
    expect(account.replaceSidebarSelection).toHaveBeenCalled(),
  );
  expect((await account.readTeamSidebar(winter))?.selectedChannel).toBe(design);
  expect(command().visit?.coveredBy).toBe("info");
  fireEvent.keyDown(window, { key: "Escape" });
  expect(command().visit?.channelId).toBe(home);
});

test("Back from a manual thread focuses its opening row", async () => {
  resizeWorkspace(1180);
  publishedConversation("Source");
  await openDesign();
  const opener = async () => {
    const row = (await screen.findByText(root.message)).closest<HTMLElement>(
      "[data-post-id]",
    );
    if (!row) throw Error("Missing opener");
    return row;
  };
  const button = within(await opener()).getByRole("button", {
    name: /Open thread/,
  });
  button.focus();
  fireEvent.click(button);
  (await screen.findByRole("textbox", { name: "Reply in thread…" })).focus();
  await clickButton(/^Back(:|$)/);
  await waitFor(async () =>
    expect((await opener()).contains(document.activeElement)).toBe(true),
  );
});

test("a confirmed choice cancels the queued Back write to an older visit", async () => {
  resizeWorkspace(1180);
  const { account } = boot();
  await openDesign();
  const pending = deferred();
  const select = account.selectSidebarChannel.getMockImplementation();
  if (!select) throw Error("Missing picker");
  account.selectSidebarChannel
    .mockClear()
    .mockImplementationOnce(async (...args) => {
      await pending.promise;
      return select(...args);
    });
  await room("Third channel");
  act(() => {
    command().back(true);
  });
  await waitFor(() => expect(command().notice).toBe("busy"));
  await act(async () => pending.resolve());
  await waitFor(() => expect(command().notice).toBeUndefined());
  expect(command().visit?.channelId).toBe(design);
  expect((await account.readTeamSidebar(winter))?.selectedChannel).toBe(other);
  expect(
    screen.getByRole("textbox", { name: "Message #Third channel…" }),
  ).toBeTruthy();
});

test("Saved retains its own scroll position across a team change", async () => {
  resizeWorkspace(1180);
  boot();
  await openDesign();
  await clickButton("Saved messages");
  const list = async () => {
    const panel = await screen.findByRole("complementary", {
      name: "Saved messages",
    });
    await within(panel).findByRole("button", { name: /Saved root/ });
    const rows = panel.querySelector<HTMLElement>(".collection-rows");
    if (!rows) throw Error("Missing saved rows");
    return rows;
  };
  (await list()).scrollTop = 175;
  await switchTeam();
  await waitFor(() => expect(command().visit?.saved?.scroll).toBe(175));
  await back();
  await waitFor(async () => expect((await list()).scrollTop).toBe(175));
});

test("missing offline position keeps both the current screen and step for retry", async () => {
  resizeWorkspace(1180);
  const { account } = publishedConversation("Source");
  await openDesign();
  const row = (await screen.findByText(root.message)).closest<HTMLElement>(
    "[data-post-id]",
  );
  const feed = row?.closest<HTMLElement>(".timeline-scroll");
  if (!row || !feed) throw Error("Missing timeline");
  Object.defineProperties(feed, {
    clientHeight: { value: 200 },
    scrollHeight: { value: 800 },
  });
  feed.getBoundingClientRect = () => new DOMRect(0, 0, 320, 200);
  row.getBoundingClientRect = () => new DOMRect(0, 15, 320, 42);
  await room("Third channel");
  await waitFor(() =>
    expect(
      command().visit?.reading?.anchors.some((a) => a.id === root.id),
    ).toBe(true),
  );
  const before = command().visit;
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  act(() => window.dispatchEvent(new Event("offline")));
  const read = account.readChannelWindow.getMockImplementation();
  if (!read) throw Error("Missing window");
  account.readChannelWindow.mockImplementation(async (q, opts) =>
    q.channelId === design ? null : read(q, opts),
  );
  await back();
  expect(command().notice).toBe("offline");
  expect(command().visit).toBe(before);
  expect((await account.readTeamSidebar(winter))?.selectedChannel).toBe(other);
  account.readChannelWindow.mockImplementation(read);
  await back();
  expect(command().visit?.channelId).toBe(home);
  online.mockRestore();
});

test("an offline thread needs a local window before accepting the visit", async () => {
  resizeWorkspace(1180);
  const { account } = publishedConversation(
    `[Open reply](${href(response.id)})`,
  );
  await openDesign();
  fireEvent.click(await screen.findByRole("link", { name: "Open reply" }));
  await waitForPublishedReceipt(response.id);
  await room("Third channel");
  await waitFor(() => expect(command().visit?.rootId).toBe(root.id));
  const before = command().visit;
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  act(() => window.dispatchEvent(new Event("offline")));
  account.readThreadWindow.mockResolvedValueOnce({ kind: "missing" });
  await back();
  expect(command().notice).toBe("offline");
  expect(command().visit).toBe(before);
  expect((await account.readTeamSidebar(winter))?.selectedChannel).toBe(other);
  online.mockRestore();
});

test("a compact thread keeps the covered channel anchor through a team switch", async () => {
  resizeWorkspace(390);
  publishedConversation("Source");
  await openDesign();
  const post = (await screen.findByText(root.message)).closest<HTMLElement>(
    "[data-post-id]",
  );
  const feed = post?.closest<HTMLElement>(".timeline-scroll");
  if (!post || !feed) throw Error("Missing timeline");
  let hidden = false;
  Object.defineProperties(feed, {
    clientHeight: { get: () => (hidden ? 0 : 200) },
    scrollHeight: { value: 800 },
  });
  feed.getBoundingClientRect = () =>
    hidden ? new DOMRect() : new DOMRect(0, 0, 320, 200);
  post.getBoundingClientRect = () => new DOMRect(0, 15, 320, 42);
  fireEvent.click(within(post).getByRole("button", { name: /Open thread/ }));
  await screen.findByRole("textbox", { name: "Reply in thread…" });
  hidden = true;
  await switchTeam();
  await waitFor(() => expect(command().visit?.rootId).toBe(root.id));
  expect(command().visit?.reading?.anchors).toContainEqual({
    id: root.id,
    offset: 15,
    published: true,
  });
  await back();
  await screen.findByRole("textbox", { name: "Reply in thread…" });
});

test.skipIf(!isAndroid)(
  "opening the drawer cancels a late Back write",
  async () => {
    resizeWorkspace(390);
    const { account } = boot();
    await openDesign();
    const pending = deferred();
    const select = account.selectSidebarChannel.getMockImplementation();
    if (!select) throw Error("Missing picker");
    account.selectSidebarChannel
      .mockClear()
      .mockImplementationOnce(async (...args) => {
        await pending.promise;
        return select(...args);
      });
    act(() => {
      command().back(true);
    });
    await waitFor(() =>
      expect(account.selectSidebarChannel).toHaveBeenCalledWith(winter, home),
    );
    await clickButton("Open channels");
    await act(async () => pending.resolve());
    await waitFor(() =>
      expect(account.replaceSidebarSelection).toHaveBeenCalled(),
    );
    expect((await account.readTeamSidebar(winter))?.selectedChannel).toBe(
      design,
    );
    expect(command().visit?.channelId).toBe(home);
  },
);

test.each([true, false])(
  "a directory visit restores its position with a selected channel: %s",
  async (selected) => {
    resizeWorkspace(1180);
    const { account } = boot();
    if (!selected)
      await account.replaceSidebarSelection(winter, "0".repeat(32), {
        kind: "list",
      });
    await clickButton(/Team menu, Winter/i);
    await clickButton("Channel directory");
    const list = async () => {
      const directory = await screen.findByRole("main", { name: "Directory" });
      const pane = directory.querySelector<HTMLElement>(
        ".directory-scroll:not([hidden])",
      );
      if (!pane) throw Error("No directory");
      return pane;
    };
    (await list()).scrollTop = 175;
    await switchTeam();
    await waitFor(() => expect(command().visit?.directory?.top).toBe(175));
    expect(command().visit?.channelId).toBe(selected ? home : null);
    await back();
    await waitFor(async () => expect((await list()).scrollTop).toBe(175));
    expect((await account.readJoinedTeams())?.selectedTeam).toBe(winter);
    expect((await account.readTeamSidebar(winter))?.selectedChannel).toBe(
      selected ? home : null,
    );
  },
);

test("the directory visit restores the Available tab and filter after the rows arrive", async () => {
  resizeWorkspace(1180);
  const { account } = boot();
  account.readSavedTeamRoles.mockResolvedValue({
    systemRoles: "",
    definitions: [
      {
        name: "writer",
        permissions: [
          "create_post",
          "read_channel_content",
          "list_team_channels",
          "join_public_channels",
        ],
      },
    ],
  });
  const items = [
    {
      id: "x".repeat(26),
      name: "release",
      displayName: "Release notes",
      kind: "O" as const,
      deleteAt: 0,
      header: "",
      purpose: "",
    },
  ];
  account.readChannelDirectoryPage.mockResolvedValue({ items, hasMore: false });
  account.searchChannelDirectory.mockResolvedValue(items);
  await clickButton(/Team menu, Winter/i);
  await clickButton("Channel directory");
  const available = { name: "Available" };
  fireEvent.click(await screen.findByRole("tab", available));
  fireEvent.change(await screen.findByRole("searchbox"), {
    target: { value: "release" },
  });
  const list = async () =>
    (
      await screen.findByRole("button", { name: "Release notes" })
    ).closest<HTMLElement>(".directory-scroll");
  const before = await list();
  if (!before) throw Error("No available directory");
  before.scrollTop = 135;
  await switchTeam();
  await waitFor(() =>
    expect(command().visit?.directory?.filter).toBe("release"),
  );
  await back();
  await screen.findByRole("tab", { ...available, selected: true });
  await waitFor(async () => expect((await list())?.scrollTop).toBe(135));
});

test("linked thread Back keeps focus between narrow and wide headers", async () => {
  const resize = resizeWorkspace(1180);
  publishedConversation(`[Open reply](${href(response.id)})`);
  await openDesign();
  fireEvent.click(await screen.findByRole("link", { name: "Open reply" }));
  await waitForPublishedReceipt(response.id);
  const arrow = () => screen.getByRole("button", { name: /^Back to link/ });
  arrow().focus();
  for (const width of [400, 1180]) {
    resize(width);
    await waitFor(() => expect(document.activeElement === arrow()).toBe(true));
  }
});

test("a search result owns Back before an earlier link", async () => {
  resizeWorkspace(1180);
  publishedConversation(`[Open post](${href(root.id)})`);
  await openDesign();
  fireEvent.click(await screen.findByRole("link", { name: "Open post" }));
  await waitForPublishedReceipt(root.id);
  const results = await search();
  const hit = { name: "Search reply snippet" };
  fireEvent.click(await results.findByRole("button", hit));
  await screen.findByRole("button", { name: /^Back to results/ });
  await clickButton(/^Back$/);
  const row = await screen.findByRole("button", hit);
  await waitFor(() => expect(document.activeElement === row).toBe(true));
  expect(command().previous?.link.href).toBe(href(root.id));
});

test("conversation Back stays focused across header changes", async () => {
  const resize = resizeWorkspace(1180);
  boot();
  await openSyntheticDesign();
  const arrow = () => screen.getByRole("button", { name: /^Back: .*Home/ });
  (await screen.findByRole("button", { name: /^Back: .*Home/ })).focus();
  for (const width of [400, 1180]) {
    resize(width);
    await waitFor(() => expect(document.activeElement === arrow()).toBe(true));
  }
});

test.skipIf(!usesCommandKey).each(["button", "composer"])(
  "Command+[ uses the character or a non-Latin position in the %s",
  async (control) => {
    resizeWorkspace(1180);
    boot();
    await openSyntheticDesign();
    await waitFor(() => expect(command().visit?.channelId).toBe(home));
    await room("Third channel");
    await waitFor(() => expect(command().visit?.channelId).toBe(design));
    for (const [key, code, channel] of [
      ["[", "Minus", "Design"],
      ["х", "BracketLeft", "Home"],
    ]) {
      const field = await screen.findByRole("textbox", { name: /^Message #/ });
      const target =
        control === "composer"
          ? field
          : await screen.findByRole("button", { name: /^Back:/ });
      target.focus();
      expect(
        fireEvent.keyDown(target, {
          metaKey: true,
          key: "x",
          code: "BracketLeft",
        }),
      ).toBe(true);
      expect(fireEvent.keyDown(target, { metaKey: true, key, code })).toBe(
        false,
      );
      await screen.findByRole("textbox", { name: `Message #${channel}…` });
    }
  },
);

test.each(["Mentions", "Reactions", "Saved messages"])(
  "%s closes before Back follows an older link",
  async (name) => {
    resizeWorkspace(1180);
    const { account } = publishedConversation(`[Open post](${href(root.id)})`);
    account.openRecentMentions.mockResolvedValue({
      filterKey: "mentions",
      readPage: vi.fn().mockResolvedValue({
        items: [],
        firstInaccessiblePostTime: 0,
        nextPage: null,
      }),
    });
    await openDesign();
    const link = { name: "Open post" };
    fireEvent.click(await screen.findByRole("link", link));
    await waitForPublishedReceipt(root.id);
    await clickButton(name === "Reactions" ? "Reactions to my messages" : name);
    const panel = await screen.findByRole("complementary", { name });
    await clickButton(/^Back(:|$)/);
    await waitFor(() => expect(panel.isConnected).toBe(false));
    await clickButton(/^Back to link/);
    await waitFor(() =>
      expect(document.activeElement === screen.getByRole("link", link)).toBe(
        true,
      ),
    );
  },
);

test("Back announces the search collapse and then the original visit", async () => {
  resizeWorkspace(1180);
  boot();
  await openDesign();
  await search();
  await clickButton("Back: collapse search results");
  await screen.findByRole("button", { name: /^Back: .*Home/ });
  expect(command().visit?.channelId).toBe(home);
});

test
  .skipIf(!isAndroid && !isDesktop)
  .each(isAndroid ? ["system"] : ["keyboard", "mouse"])(
  "%s Back cancels a preparing Reactions list before changing channels",
  async (input) => {
    resizeWorkspace(1180);
    const { account } = boot();
    await openDesign();
    const read = deferred();
    const change = deferred();
    account.readReceivedReactions.mockImplementationOnce(async () => {
      await read.promise;
      return { membership: "0", items: [], next: null };
    });
    const select = account.selectSidebarChannel.getMockImplementation();
    if (!select) throw Error("Missing picker");
    account.selectSidebarChannel.mockImplementationOnce(async (...args) => {
      await change.promise;
      return select(...args);
    });
    await clickButton("Reactions to my messages");
    await waitFor(() =>
      expect(account.readReceivedReactions).toHaveBeenCalled(),
    );
    if (input === "system") act(() => nativeBack?.());
    else if (input === "mouse") fireEvent.mouseUp(window, { button: 3 });
    else
      fireEvent.keyDown(
        window,
        usesCommandKey
          ? { metaKey: true, key: "[", code: "BracketLeft" }
          : { altKey: true, key: "ArrowLeft" },
      );
    await waitFor(() =>
      expect(account.selectSidebarChannel).toHaveBeenCalledWith(winter, home),
    );
    await act(async () => read.resolve());
    await act(async () => change.resolve());
    await screen.findByRole("textbox", { name: "Message #Home…" });
    expect(
      screen.queryByRole("complementary", { name: "Reactions" }),
    ).toBeNull();
  },
);

test.each(["Saved messages", "Reactions", "Mentions"])(
  "%s stays open over a new channel and closes only once",
  async (name) => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    resizeWorkspace(1180);
    const { account } = boot();
    account.openRecentMentions.mockResolvedValue({
      filterKey: "mentions",
      readPage: vi.fn().mockResolvedValue({
        items: [],
        firstInaccessiblePostTime: 0,
        nextPage: null,
      }),
    });
    await openDesign();
    await clickButton(name === "Reactions" ? "Reactions to my messages" : name);
    const panel = await screen.findByRole("complementary", { name });
    const reads = () =>
      [
        account.readSavedPosts,
        account.openRecentMentions,
        account.readReceivedReactions,
      ].map((load) => load.mock.calls.length);
    const before = reads();
    const rows = panel.querySelector<HTMLElement>(".collection-rows");
    if (!rows) throw Error("Missing collection scroller");
    rows.scrollTop = 145;
    await room("Third channel");
    await waitFor(() => expect(command().visit?.channelId).toBe(design));
    expect(command().visit?.surface).toBeUndefined();
    expect(screen.getByRole("complementary", { name })).toBe(panel);
    expect(panel.querySelector(".collection-rows")).toBe(rows);
    expect(rows.scrollTop).toBe(145);
    expect(reads()).toEqual(before);
    await screen.findByRole("button", { name: "Search in this conversation" });
    await waitFor(() =>
      expect(account.recordChannelVisit).toHaveBeenCalledWith(winter, other),
    );
    fireEvent.click(screen.getByRole("button", { name: /^Back$/ }));
    await waitFor(() => expect(panel.isConnected).toBe(false));
    expect((await account.readTeamSidebar(winter))?.selectedChannel).toBe(
      other,
    );
    await back();
    expect((await account.readTeamSidebar(winter))?.selectedChannel).toBe(
      design,
    );
    expect(command().visit?.channelId).toBe(home);
    expect(screen.queryByRole("complementary", { name })).toBeNull();
  },
);

test("returning to a reaction row restores the channel behind it without adding a visit", async () => {
  resizeWorkspace(1180);
  const { account } = boot();
  account.readReceivedReactions.mockResolvedValue({
    membership: "0",
    items: [{ at: 100, post: { ...root, message: "Follow this reaction" } }],
    next: null,
  });
  await openDesign();
  await clickButton("Reactions to my messages");
  await screen.findByRole("button", { name: /Follow this reaction/ });
  await room("Third channel");
  await clickButton(/Follow this reaction/);
  await clickButton("Back to reactions");
  const restored = await screen.findByRole("button", {
    name: /Follow this reaction/,
  });
  await waitFor(() => expect(document.activeElement).toBe(restored));
  expect((await account.readTeamSidebar(winter))?.selectedChannel).toBe(other);
  await clickButton(/^Back$/);
  await waitFor(() => expect(restored.isConnected).toBe(false));
  expect(command().visit?.channelId).toBe(design);
  await back();
  expect(command().visit?.channelId).toBe(home);
});

test("rejecting a choice behind Saved leaves the panel opener unchanged", async () => {
  resizeWorkspace(1180);
  const { account } = boot();
  await openDesign();
  await clickButton("Saved messages");
  const panel = await screen.findByRole("complementary", {
    name: "Saved messages",
  });
  const before = command().visit;
  account.selectSidebarChannel.mockResolvedValueOnce(null);
  await clickButton(/^(# )?Third channel$/);
  await waitFor(() =>
    expect(account.selectSidebarChannel).toHaveBeenCalledWith(winter, other),
  );
  expect(command().visit).toBe(before);
  expect(panel.isConnected).toBe(true);
  await clickButton(/^Back$/);
  await waitFor(() => expect(panel.isConnected).toBe(false));
  expect(command().visit?.channelId).toBe(home);
});

test.each([
  { accepted: false, closeEarly: false, unread: true },
  { accepted: true, closeEarly: false, unread: true },
  { accepted: false, closeEarly: true, unread: true },
  { accepted: true, closeEarly: true, unread: true },
  { accepted: true, closeEarly: true, unread: false },
  { accepted: true, closeEarly: false, unread: false },
])(
  "a rejected second choice behind Saved restores the last committed channel ($accepted, close while pending: $closeEarly, unread: $unread)",
  async ({ accepted, closeEarly, unread }) => {
    resizeWorkspace(1180);
    const { account } = boot();
    const read = account.readTeamSidebar.getMockImplementation();
    const select = account.selectSidebarChannel.getMockImplementation();
    if (!read || !select) throw Error("No sidebar");
    account.readTeamSidebar.mockImplementation(async (...args) => {
      const sidebar = await read(...args);
      const third = sidebar?.data.channels.find((c) => c.id === other);
      if (unread && third)
        Object.assign(third, {
          lastViewedAt: 1,
          mentionCount: 1,
          mentionCountRoot: 1,
        });
      return sidebar;
    });
    await openDesign();
    if (!unread) {
      account.readChannelWindow.mockImplementation(async ({ channelId }) => ({
        posts: [{ ...root, channelId, message: "Retained message" }],
        older: { kind: "end" },
        newer: { kind: "end" },
        firstInaccessiblePostTime: 0,
      }));
      await room("Third channel");
      const pane = (await screen.findByText("Retained message")).closest(
        ".timeline-scroll",
      );
      if (!pane) throw Error("No timeline");
      Object.defineProperty(pane, "clientHeight", {
        value: 600,
        configurable: true,
      });
      await room("Design");
      await waitFor(() => expect(command().visit?.channelId).toBe(other));
    }
    await clickButton("Saved messages");
    const panel = await screen.findByRole("complementary", {
      name: "Saved messages",
    });
    const pending = deferred();
    account.selectSidebarChannel
      .mockImplementationOnce(async (...args) => {
        await pending.promise;
        return accepted ? select(...args) : null;
      })
      .mockResolvedValueOnce(null);
    await clickButton(/^(# )?Third channel/);
    if (unread)
      await screen.findByRole("textbox", { name: "Message #Third channel…" });
    await waitFor(() =>
      expect(account.selectSidebarChannel).toHaveBeenLastCalledWith(
        winter,
        other,
      ),
    );
    if (!unread)
      expect(
        screen.getByRole("textbox", { name: "Message #Design…" }),
      ).toBeTruthy();
    if (closeEarly) await clickButton("Close collection");
    await clickButton(
      unread
        ? /^(# )?Home$/
        : closeEarly
          ? /^(# )?Design$/
          : /^(# )?Third channel$/,
    );
    await act(async () => pending.resolve());
    await screen.findByText("Couldn’t save the selected channel.");
    expect((await account.readTeamSidebar(winter))?.selectedChannel).toBe(
      accepted ? other : design,
    );
    if (!unread && !closeEarly)
      expect(account.selectSidebarChannel.mock.calls.slice(-2)).toEqual([
        [winter, other],
        [winter, other],
      ]);
    expect(panel.isConnected).toBe(!closeEarly);
    expect(
      screen.getByRole("textbox", {
        name: accepted ? "Message #Third channel…" : "Message #Design…",
      }),
    ).toBeTruthy();
    if (!closeEarly) await clickButton("Close collection");
    expect(command().visit?.channelId).toBe(accepted ? design : home);
    expect(command().visit?.surface).toBeUndefined();
    if (accepted) {
      await clickButton("Back: # Design");
      await screen.findByRole("textbox", { name: "Message #Design…" });
      expect(command().visit?.channelId).toBe(unread ? home : other);
    }
  },
);

async function quickThird() {
  fireEvent.keyDown(document, {
    code: "KeyK",
    key: "k",
    ...workspaceCommandModifier(),
  });
  const picker = within(
    await screen.findByRole("dialog", { name: "Find a channel" }),
  );
  fireEvent.change(picker.getByRole("combobox"), {
    target: { value: "Third" },
  });
  fireEvent.click(await picker.findByRole("option", { name: /Third channel/ }));
}

test.each([
  [1180, 1180],
  [390, 390],
  [1180, 390],
])(
  "quick choice behind Saved at %i → %i px returns to the previous conversation",
  async (initial, width) => {
    const resize = resizeWorkspace(initial);
    publishedConversation("Source");
    if (initial !== width) {
      await screen.findByRole("textbox", { name: "Message #Home…" });
      await clickButton("Saved messages");
      await screen.findByRole("complementary", { name: "Saved messages" });
      await room("Design");
      await waitFor(() => expect(command().visit?.surface).toBeUndefined());
    } else await openDesign();
    const post = (await screen.findByText(root.message)).closest<HTMLElement>(
      "[data-post-id]",
    );
    const feed = post?.closest<HTMLElement>(".timeline-scroll");
    if (!feed || !post) throw Error("Missing timeline");
    let visible = true;
    Object.defineProperties(feed, {
      clientHeight: { get: () => (visible ? 200 : 0) },
      scrollHeight: { get: () => (visible ? 1400 : 0) },
      scrollTop: { get: () => (visible ? 500 : 0), set: () => {} },
    });
    feed.getBoundingClientRect = () =>
      visible ? new DOMRect(0, 0, 320, 200) : new DOMRect();
    post.getBoundingClientRect = () =>
      visible ? new DOMRect(0, 12, 320, 42) : new DOMRect();
    if (initial !== width) {
      fireEvent.scroll(feed);
      resize(width);
    } else await clickButton("Saved messages");
    const panel = await screen.findByRole("complementary", {
      name: "Saved messages",
    });
    visible = width === 1180;
    await quickThird();
    await screen.findByRole("textbox", { name: "Message #Third channel…" });
    await waitFor(() => expect(command().visit?.channelId).toBe(design));
    expect(command().visit?.reading?.top).toBe(500);
    expect(command().visit?.reading?.anchors).toContainEqual({
      id: root.id,
      offset: 12,
      published: true,
    });
    const goBack = () => {
      if (isAndroid) act(() => nativeBack?.());
      else
        fireEvent.keyDown(
          window,
          usesCommandKey
            ? { metaKey: true, key: "[", code: "BracketLeft" }
            : { altKey: true, key: "ArrowLeft" },
        );
    };
    if (width === 1180) {
      expect(panel.isConnected).toBe(true);
      resizeWorkspace(390);
      await screen.findByRole("complementary", { name: "Saved messages" });
      goBack();
    }
    await waitFor(() => expect(panel.isConnected).toBe(false));
    expect(command().visit?.surface).toBeUndefined();
    goBack();
    await screen.findByRole("textbox", { name: "Message #Design…" });
    expect(command().visit?.channelId).toBe(home);
  },
);

test.each(["Saved messages", "Reactions to my messages"])(
  "a panel replaced by %s is not a second stop on the same timeline",
  async (name) => {
    resizeWorkspace(1180);
    boot();
    await openDesign();
    await clickButton("Channel info");
    await screen.findByRole("complementary", { name: "About this channel" });
    await clickButton(name);
    await screen.findByRole("complementary", {
      name: /Saved messages|Reactions/,
    });
    await room("Third channel");
    await waitFor(() => expect(command().visit?.channelId).toBe(design));
    await clickButton(/^Back$/);
    await back();
    expect(command().visit?.channelId).toBe(home);
  },
);

test("Back from a foreign mention restores the conversation behind Mentions", async () => {
  resizeWorkspace(1180);
  const { account } = boot({ cross: true });
  account.openRecentMentions.mockResolvedValue({
    filterKey: "mentions",
    readPage: vi.fn().mockResolvedValue({
      items: [{ ...root, message: "Foreign mention" }],
      firstInaccessiblePostTime: 0,
      nextPage: null,
    }),
  });
  await screen.findByRole("textbox", { name: "Message #Home…" });
  await room("Third channel");
  await waitFor(() => expect(command().visit?.channelId).toBe(home));
  await clickButton("Mentions");
  await clickButton(/Foreign mention/);
  await screen.findByRole("textbox", { name: "Message #Design…" });
  await clickButton(/^Back: /);
  await screen.findByRole("textbox", { name: "Message #Third channel…" });
  await waitFor(() => expect(command().visit?.channelId).toBe(home));
});

test("closing Saved while the selection is pending preserves the channel visit", async () => {
  resizeWorkspace(1180);
  const { account } = boot();
  await openDesign();
  await clickButton("Saved messages");
  await screen.findByRole("complementary", { name: "Saved messages" });
  const pending = deferred();
  const select = account.selectSidebarChannel.getMockImplementation();
  if (!select) throw Error("Missing picker");
  account.selectSidebarChannel.mockImplementationOnce(async (...args) => {
    await pending.promise;
    return select(...args);
  });
  await clickButton(/^(# )?Third channel$/);
  await waitFor(() =>
    expect(account.selectSidebarChannel).toHaveBeenCalledWith(winter, other),
  );
  await clickButton("Close collection");
  await act(async () => pending.resolve());
  await screen.findByRole("textbox", { name: "Message #Third channel…" });
  await waitFor(() => expect(command().visit?.channelId).toBe(design));
  await clickButton("Back: # Design");
  await screen.findByRole("textbox", { name: "Message #Design…" });
  expect(command().visit?.channelId).toBe(home);
});

test.each(["Reactions", "Mentions", "Saved messages"])(
  "standalone %s docks over a channel chosen from Threads",
  async (name) => {
    resizeWorkspace(1180);
    const { account } = boot();
    account.openRecentMentions.mockResolvedValue({
      filterKey: "mentions",
      readPage: vi.fn().mockResolvedValue({
        items: [],
        firstInaccessiblePostTime: 0,
        nextPage: null,
      }),
    });
    await openDesign();
    await clickButton(/^Threads/);
    await screen.findByRole("tab", { name: /^Unread/ });
    await clickButton(name === "Reactions" ? "Reactions to my messages" : name);
    const panel = await screen.findByRole("complementary", { name });
    if (name !== "Saved messages")
      expect(panel.hasAttribute("data-standalone")).toBe(true);
    const rows = panel.querySelector<HTMLElement>(".collection-rows");
    if (!rows) throw Error("Missing scroller");
    rows.scrollTop = 117;
    await room("Third channel");
    await waitFor(() =>
      expect(panel.hasAttribute("data-standalone")).toBe(false),
    );
    expect(screen.getByRole("complementary", { name })).toBe(panel);
    expect(panel.querySelector(".collection-rows")).toBe(rows);
    expect(rows.scrollTop).toBe(117);
    await clickButton(/^Back$/);
    await clickButton("Back: # Design");
    await screen.findByRole("textbox", { name: "Message #Design…" });
    await screen.findByRole("button", { name: "Back: # Home" });
  },
);

test.each(["accept", "reject", "close"])(
  "a reaction row waits for the pending channel choice (%s)",
  async (outcome) => {
    resizeWorkspace(1180);
    const { account } = boot();
    account.readReceivedReactions.mockResolvedValue({
      membership: "0",
      items: [{ at: 100, post: { ...root, message: "Read reaction" } }],
      next: null,
    });
    await openDesign();
    await clickButton("Reactions to my messages");
    await screen.findByRole("button", { name: /Read reaction/ });
    const pending = deferred();
    const select = account.selectSidebarChannel.getMockImplementation();
    if (!select) throw Error("No sidebar");
    account.selectSidebarChannel.mockImplementationOnce(async (...args) => {
      await pending.promise;
      return outcome === "reject" ? null : select(...args);
    });
    await room("Third channel");
    await waitFor(() =>
      expect(account.selectSidebarChannel).toHaveBeenLastCalledWith(
        winter,
        other,
      ),
    );
    await clickButton(/Read reaction/);
    if (outcome === "close") await clickButton("Reactions to my messages");
    await act(async () => pending.resolve());
    if (outcome !== "close") {
      await clickButton("Back to reactions");
      await screen.findByRole("textbox", {
        name:
          outcome === "reject" ? "Message #Design…" : "Message #Third channel…",
      });
      await clickButton(/^Back$/);
    }
    if (outcome !== "reject") {
      await clickButton("Back: # Design");
      await screen.findByRole("textbox", { name: "Message #Design…" });
    }
    await screen.findByRole("button", { name: "Back: # Home" });
  },
);

test.each(["navigate", "reject", "accept"])(
  "the original conversation after leaving a reaction row (%s)",
  async (action) => {
    resizeWorkspace(1180);
    const { account } = boot();
    account.readReceivedReactions.mockResolvedValue({
      membership: "0",
      items: [{ at: 100, post: { ...root, message: "Read reaction" } }],
      next: null,
    });
    await openDesign();
    await room("Third channel");
    await clickButton("Reactions to my messages");
    await clickButton(/Read reaction/);
    await screen.findByRole("button", { name: "Back to reactions" });
    if (action !== "navigate") {
      const pending = deferred();
      const select = account.selectSidebarChannel.getMockImplementation();
      if (!select) throw Error("No sidebar");
      account.selectSidebarChannel.mockImplementationOnce(async (...args) => {
        await pending.promise;
        return action === "accept" ? select(...args) : null;
      });
      await clickButton("Back to reactions");
      await waitFor(() =>
        expect(account.selectSidebarChannel).toHaveBeenLastCalledWith(
          winter,
          other,
        ),
      );
      expect(command().visit?.channelId).toBe(other);
      await act(async () => pending.resolve());
      if (action === "accept") {
        await waitFor(() => expect(command().visit?.channelId).toBe(design));
        return;
      }
      await screen.findByText("Couldn’t save the selected channel.");
      expect((await account.readTeamSidebar(winter))?.selectedChannel).toBe(
        design,
      );
      await clickButton(/^Back$/);
    } else {
      await room("Home");
      await clickButton("Back: # Design");
    }
    await screen.findByRole("textbox", { name: "Message #Design…" });
    await clickButton("Back: # Third channel");
    await screen.findByRole("textbox", { name: "Message #Third channel…" });
    expect(command().visit?.channelId).toBe(design);
  },
);

test.each(["Saved messages", "Reactions to my messages", "Mentions"])(
  "%s after Directory leaves only one visit to Design",
  async (name) => {
    resizeWorkspace(1180);
    const { account } = boot();
    account.openRecentMentions.mockResolvedValue({
      filterKey: "mentions",
      readPage: vi.fn().mockResolvedValue({
        items: [],
        firstInaccessiblePostTime: 0,
        nextPage: null,
      }),
    });
    await openDesign();
    await clickButton(/Team menu, Winter/i);
    await clickButton("Channel directory");
    await screen.findByRole("main", { name: "Directory" });
    await clickButton(name);
    await screen.findByRole("complementary", {
      name: /Saved messages|Reactions|Mentions/,
    });
    await room("Third channel");
    await clickButton(/^Back$/);
    await clickButton("Back: # Design");
    await screen.findByRole("button", { name: "Back: # Home" });
  },
);

test.each([
  [390, 390, false],
  [1180, 1180, false],
  [1180, 390, true],
  [390, 1180, true],
] as const)(
  "a pending layout change from %i to %i applies only on selection success (%s)",
  async (from, to, accept) => {
    const resize = resizeWorkspace(from);
    const { account } = boot();
    await openDesign();
    await clickButton("Saved messages");
    const panel = await screen.findByRole("complementary", {
      name: "Saved messages",
    });
    const pending = deferred();
    const select = account.selectSidebarChannel.getMockImplementation();
    if (!select) throw Error("Missing picker");
    account.selectSidebarChannel.mockImplementationOnce(async (...args) => {
      await pending.promise;
      return accept ? select(...args) : null;
    });
    await quickThird();
    await waitFor(() =>
      expect(account.selectSidebarChannel).toHaveBeenCalledWith(winter, other),
    );
    expect(panel.isConnected).toBe(true);
    resize(to);
    await act(async () => pending.resolve());
    if (!accept) {
      expect(
        screen.getByRole("complementary", { name: "Saved messages" }),
      ).toBe(panel);
      expect(command().visit?.coveredBy).toBe("saved");
      await clickButton("Close collection");
      await screen.findByRole("textbox", { name: "Message #Design…" });
      return;
    }
    await screen.findByRole("textbox", { name: "Message #Third channel…" });
    await waitFor(() => expect(panel.isConnected).toBe(to === 1180));
    expect(command().visit?.channelId).toBe(design);
    expect(command().visit?.surface).toBeUndefined();
  },
);
