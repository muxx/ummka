import {
  boot,
  deferred,
  href,
  observedReadingHistory,
  openSyntheticDesign,
  publishedConversation,
  waitForPublishedReceipt,
} from "./system-post-app.test-utils.ts";

// Install the native mocks before importing the application.

import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { isMobile } from "../build-platform.ts";
import { useMessageNavigation } from "../entry/use-message-navigation.tsx";
import {
  design,
  home,
  other,
  root,
  winter,
} from "./navigation-app.test-utils.tsx";

import { resizeWorkspace } from "./workspace-dom.test-utils.ts";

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
async function room(name: string) {
  const button = () =>
    screen.queryByRole("button", { name: new RegExp(`^(# )?${name}$`) });
  if (isMobile && !button())
    fireEvent.click(await screen.findByRole("button", { name: "Channels" }));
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
  await openSyntheticDesign();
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
  if (isMobile)
    fireEvent.click(await screen.findByRole("button", { name: "Channels" }));
  fireEvent.click(
    await screen.findByRole("button", { name: /Team menu, Winter/i }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Teams and servers" }),
  );
  fireEvent.click(await screen.findByRole("button", { name: "Summer" }));
  await waitFor(() => expect(command().visit?.channelId).toBe(design));
  await back();
  await screen.findByRole("textbox", { name: "Message #Design…" });
  expect((await account.readJoinedTeams())?.selectedTeam).toBe(winter);
  expect(command().visit?.channelId).toBe(home);
});

test("a removed channel is skipped without selecting it", async () => {
  const { account } = boot();
  await openSyntheticDesign();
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
  await openSyntheticDesign();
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
  await openSyntheticDesign();
  await waitFor(() => expect(command().visit?.channelId).toBe(home));
  const before = command().visit;
  account.selectSidebarChannel.mockResolvedValueOnce(null);
  if (isMobile)
    fireEvent.click(await screen.findByRole("button", { name: "Channels" }));
  fireEvent.click(
    await screen.findByRole("button", { name: /^(# )?Third channel$/ }),
  );
  await waitFor(() =>
    expect(account.selectSidebarChannel).toHaveBeenCalledWith(winter, other),
  );
  expect(command().visit).toBe(before);
});

test("returning to a channel reopens Files at its original level and closing it removes that step", async () => {
  resizeWorkspace(1180);
  boot();
  await openSyntheticDesign();
  await screen.findByRole("textbox", { name: "Message #Design…" });
  fireEvent.click(await screen.findByRole("button", { name: "Channel info" }));
  fireEvent.click(await screen.findByRole("button", { name: "Channel files" }));
  await screen.findByRole("complementary", { name: "Channel files" });
  await room("Third channel");
  await waitFor(() => expect(command().visit?.channelId).toBe(design));
  await back();
  await screen.findByRole("complementary", { name: "Channel files" });
  fireEvent.keyDown(window, { key: "Escape" });
  await screen.findByRole("complementary", { name: "About this channel" });
  fireEvent.keyDown(window, { key: "Escape" });
  expect(command().visit?.channelId).toBe(home);
});

test("a section above channel info restores the panel before the earlier channel", async () => {
  resizeWorkspace(1180);
  boot();
  await openSyntheticDesign();
  await screen.findByRole("textbox", { name: "Message #Design…" });
  fireEvent.click(await screen.findByRole("button", { name: "Channel info" }));
  await screen.findByRole("complementary", { name: "About this channel" });
  fireEvent.click(
    await screen.findByRole("button", { name: "Saved messages" }),
  );
  await screen.findByRole("complementary", { name: "Saved messages" });
  await waitFor(() => expect(command().visit?.coveredBy).toBe("saved"));
  await back();
  await screen.findByRole("complementary", { name: "About this channel" });
  expect(command().visit?.channelId).toBe(home);
});
