import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useRef, useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ResponseError } from "../../vendor/mattermost/index.js";
import { isAndroid, isMobile } from "../build-platform.ts";
import { projectTeamSidebar } from "../mattermost/team-sidebar.ts";
import {
  DirectoryHeading,
  type DirectoryProgress,
} from "./DirectorySurface.tsx";
import {
  type DirectoryProps,
  TeamChannelDirectory,
} from "./TeamChannelDirectory.tsx";
import "./workspace-dom.test-utils.ts";

const teamId = "t".repeat(26),
  self = "u".repeat(26);
function room(char: string, title: string, kind = "O", deleteAt = 0) {
  return {
    id: char.repeat(26),
    displayName: title,
    name: char + "-channel",
    kind,
    deleteAt,
    purpose: "Channel description",
    header: "Release calendar",
  };
}
const mine = room("m", "General"),
  available = room("v", "Release notes"),
  privateRoom = room("p", "Private planning", "P"),
  archive = room("a", "Old public", "O", 100);
function readState(rows = [mine]): DirectoryProps["state"] {
  return {
    status: "ready",
    value: {
      selectedChannel: mine.id,
      data: projectTeamSidebar({
        teamId,
        categories: [],
        channels: rows.map((r) => ({
          channel: {
            id: r.id,
            displayName: r.displayName,
            name: r.name,
            type: r.kind,
            deleteAt: r.deleteAt,
          },
          membership: { channelId: r.id, userId: self },
        })),
      }),
    },
  };
}
let atEdge: () => void;
beforeEach(() => {
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(cb: (entries: { isIntersecting: boolean }[]) => void) {
        atEdge = () => cb([{ isIntersecting: true }]);
      }
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
function Directory(
  props: Omit<DirectoryProps, "onProgress"> & {
    canBrowse: boolean;
    visible: boolean;
  },
) {
  const [progress, onProgress] = useState<DirectoryProgress | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  return (
    <>
      <header>
        <DirectoryHeading
          id="directory"
          title="Directory"
          teamName="Team"
          language="en"
          heading={heading}
          progress={progress}
          online={props.online}
          retryJoined={props.refresh}
        />
      </header>
      <TeamChannelDirectory {...props} onProgress={onProgress} />
    </>
  );
}

type Account = DirectoryProps["account"];
function setup(canBrowse = true) {
  const account = {
    readChannelDirectoryPage: vi
      .fn<Account["readChannelDirectoryPage"]>()
      .mockResolvedValue({ items: [mine, available], hasMore: false }),
    searchChannelDirectory: vi
      .fn<Account["searchChannelDirectory"]>()
      .mockResolvedValue([mine, privateRoom, archive, available]),
    needsChannelJoinCheck: () => false,
    changeOwnMembership: vi
      .fn<Account["changeOwnMembership"]>()
      .mockResolvedValue({ kind: "applied" }),
  };
  const props = {
    account,
    teamId,
    state: readState(),
    language: "en" as const,
    online: true,
    choose: vi.fn(),
    refresh: vi.fn(),
    sessionIssue: vi.fn(),
    visible: true,
    canBrowse,
  };
  const view = render(<Directory {...props} />);
  const update = (next: Partial<typeof props>) =>
    view.rerender(<Directory {...{ ...props, ...next }} />);
  return { ...props, update, unmount: view.unmount };
}
const browse = () =>
  fireEvent.click(screen.getByRole("tab", { name: "Available" }));
test("a joined refresh warning follows the tab and disappears on denial", async () => {
  const { update, refresh } = setup();
  const failed = { ...readState(), status: "network" as const };
  update({ state: failed });
  fireEvent.click(
    screen.getByRole("button", { name: "Couldn’t update channels" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(refresh).toHaveBeenCalledOnce();
  update({ state: { ...readState(), status: "refreshing" } });
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  const search = screen.getByRole("searchbox");
  search.focus();
  update({ state: failed });
  expect(document.activeElement).toBe(search);
  browse();
  expect(
    screen.queryByRole("button", { name: "Couldn’t update channels" }),
  ).toBeNull();
  fireEvent.click(screen.getByRole("tab", { name: "My channels" }));
  fireEvent.click(
    screen.getByRole("button", { name: "Couldn’t update channels" }),
  );
  expect(screen.getByRole("dialog")).toBeTruthy();
  update({ state: { ...failed, status: "forbidden" } });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Couldn’t update channels" }),
  ).toBeNull();
  expect(screen.queryByRole("list")).toBeNull();
});

test("a local joined refresh stays quiet offline except during an explicit retry", async () => {
  vi.useFakeTimers();
  const { update } = setup();
  const pending = {
    online: false,
    state: { ...readState(), status: "refreshing" as const },
  };
  const row = screen.getByRole("listitem");
  update(pending);
  await advance(5500);
  expect(screen.queryByText("Updating the list…")).toBeNull();
  update({ online: false, state: { ...readState(), status: "storage" } });
  fireEvent.click(
    screen.getByRole("button", {
      name: "Couldn’t read channels on this device",
    }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  update(pending);
  expect(screen.getByRole("dialog", { name: "Checking…" })).toBeTruthy();
  update({ online: false, state: { ...readState(), status: "offline" } });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByText("Offline · Team").closest("header")).toBeTruthy();
  expect(screen.getByRole("listitem")).toBe(row);
  expect(
    screen
      .queryByText("Offline · Saved on this device")
      ?.closest(".channel-directory"),
  ).toBeFalsy();
  update({ state: readState() });
  expect(screen.getByText("Team").closest("header")).toBeTruthy();
});

test("members browse on demand, filter active public nonmembers, return to the same page and cancel without joining", async () => {
  const { account } = setup();
  expect(account.readChannelDirectoryPage).not.toHaveBeenCalled();
  browse();
  const opener = await screen.findByRole("button", { name: "Release notes" });
  expect(screen.queryByRole("button", { name: "General" })).toBeNull();
  const search = screen.getByRole("searchbox", { name: "Find a channel" });
  fireEvent.change(search, { target: { value: "  #release  " } });
  await waitFor(() =>
    expect(account.searchChannelDirectory).toHaveBeenCalledOnce(),
  );
  expect(account.searchChannelDirectory.mock.calls[0].slice(0, 2)).toEqual([
    teamId,
    "release",
  ]);
  expect(screen.queryByRole("button", { name: "Private planning" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Old public" })).toBeNull();
  const row = await screen.findByRole("button", { name: "Release notes" });
  fireEvent.click(row);
  const dialog = within(screen.getByRole("dialog", { name: "Join channel?" }));
  expect(dialog.getByText("Release calendar", { exact: false })).toBeTruthy();
  expect(
    dialog.getByText("Channel description", { exact: false }),
  ).toBeTruthy();
  expect(document.activeElement).toBe(
    isMobile
      ? dialog.getByRole("region", { name: "Join channel?" })
      : dialog.getByRole("button", { name: "Join" }),
  );
  expect(account.changeOwnMembership).not.toHaveBeenCalled();
  fireEvent.click(
    dialog.getByRole("button", {
      name: isMobile && !isAndroid ? "Cancel" : "Close dialog",
    }),
  );
  await waitFor(() => expect(document.activeElement).toBe(row));
  fireEvent.click(screen.getByRole("tab", { name: "My channels" }));
  browse();
  expect((screen.getByRole("searchbox") as HTMLInputElement).value).toBe("");
  expect(
    (await screen.findByRole("button", { name: "Release notes" })).textContent,
  ).toBe(opener.textContent);
  expect(account.readChannelDirectoryPage).toHaveBeenCalledOnce();
});
test("a filtered full page can continue and a late page after a failed scroll can only be retried explicitly", async () => {
  const { account } = setup();
  account.readChannelDirectoryPage
    .mockResolvedValueOnce({ items: [mine], hasMore: true })
    .mockRejectedValueOnce(new TypeError("offline"))
    .mockResolvedValueOnce({ items: [available], hasMore: false });
  browse();
  await screen.findByRole("button", { name: "Load more channels" });
  act(() => atEdge());
  const retry = await screen.findByRole("button", { name: "Try again" });
  await act(async () => atEdge());
  expect(account.readChannelDirectoryPage).toHaveBeenCalledTimes(2);
  retry.focus();
  fireEvent.click(retry);
  const room = await screen.findByRole("button", { name: "Release notes" });
  expect(document.activeElement).toBe(room);
  expect(
    account.readChannelDirectoryPage.mock.calls.map(([query]) => query.page),
  ).toEqual([0, 1, 1]);
});
test("a known server refusal removes both page and search rows across a tab switch", async () => {
  const { account } = setup();
  browse();
  await screen.findByRole("button", { name: "Release notes" });
  account.searchChannelDirectory.mockRejectedValueOnce(
    new ResponseError(new Response(null, { status: 403 })),
  );
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "hidden" },
  });
  await screen.findByRole("alert");
  fireEvent.click(screen.getByRole("tab", { name: "My channels" }));
  browse();
  expect(screen.queryByRole("button", { name: "Release notes" })).toBeNull();
  expect(account.readChannelDirectoryPage).toHaveBeenCalledOnce();
});
test("confirmed and unconfirmed join wait for a fresh membership; checking never sends a second write", async () => {
  const { account, choose, refresh, update } = setup();
  account.changeOwnMembership.mockResolvedValueOnce({ kind: "unconfirmed" });
  browse();
  fireEvent.click(await screen.findByRole("button", { name: "Release notes" }));
  fireEvent.click(screen.getByRole("button", { name: "Join" }));
  const check = await screen.findByRole("button", { name: "Check membership" });
  expect(choose).not.toHaveBeenCalled();
  expect(refresh).not.toHaveBeenCalled();
  fireEvent.click(check);
  expect(refresh).toHaveBeenCalledOnce();
  update({ state: { ...readState(), status: "refreshing" } });
  expect(choose).not.toHaveBeenCalled();
  update({ state: readState([mine, available]) });
  await waitFor(() =>
    expect(choose).toHaveBeenCalledExactlyOnceWith(available.id),
  );
  expect(account.changeOwnMembership).toHaveBeenCalledExactlyOnceWith(
    { kind: "channel", id: available.id, teamId },
    "join",
    expect.any(AbortSignal),
  );
});
test("a second click cannot repeat an in-flight join; an old team never navigates after unmount", async () => {
  const { account, choose, unmount, refresh } = setup();
  let finish!: (value: { kind: "applied" }) => void;
  account.changeOwnMembership.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  browse();
  fireEvent.click(await screen.findByRole("button", { name: "Release notes" }));
  const join = screen.getByRole("button", { name: "Join" });
  fireEvent.click(join);
  fireEvent.click(join);
  const dismiss = screen.getByRole("button", {
    name: isMobile && !isAndroid ? "Cancel" : "Close dialog",
  });
  expect(dismiss.hasAttribute("disabled")).toBe(true);
  expect(account.changeOwnMembership).toHaveBeenCalledOnce();
  unmount();
  await act(async () => finish({ kind: "applied" }));
  expect(choose).not.toHaveBeenCalled();
  expect(refresh).not.toHaveBeenCalled();
});
test("a guest or missing permission never opens public rows; revocation withdraws an open confirmation", async () => {
  const { account, update } = setup(false);
  expect(screen.queryByRole("tab", { name: "Available" })).toBeNull();
  const filter = screen.getByRole("searchbox");
  fireEvent.change(filter, { target: { value: "General" } });
  expect(
    screen.getByRole("button", { name: "General, Public channel" }),
  ).toBeTruthy();
  fireEvent.change(filter, { target: { value: "hidden" } });
  expect(screen.getByText("Change your search.")).toBeTruthy();
  expect(account.readChannelDirectoryPage).not.toHaveBeenCalled();
  expect(account.searchChannelDirectory).not.toHaveBeenCalled();
  update({ canBrowse: true });
  browse();
  fireEvent.click(await screen.findByRole("button", { name: "Release notes" }));
  expect(screen.getByRole("dialog")).toBeTruthy();
  update({ canBrowse: false });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByText("Release notes")).toBeNull();
  expect(account.changeOwnMembership).not.toHaveBeenCalled();
});

test("empty available results distinguish a search miss from an empty catalog", async () => {
  const { account } = setup();
  account.readChannelDirectoryPage.mockResolvedValueOnce({
    items: [mine],
    hasMore: false,
  });
  account.searchChannelDirectory.mockResolvedValueOnce([]);
  browse();
  const field = screen.getByRole("searchbox");
  const empty = await screen.findByRole("heading", {
    name: "No available channels",
  });
  expect(empty.closest('[role="status"]')?.textContent).toContain(
    "You’ve joined all public channels on this team.",
  );
  fireEvent.change(field, { target: { value: "release" } });
  const miss = await screen.findByRole("heading", {
    name: "No matching channels",
  });
  expect(miss.closest('[role="status"]')?.textContent).toContain(
    "Change your search or switch tabs.",
  );
  fireEvent.change(field, { target: { value: "" } });
  expect(
    screen.getByRole("heading", { name: "No available channels" }),
  ).toBeTruthy();
  expect(account.readChannelDirectoryPage).toHaveBeenCalledOnce();
  expect(account.searchChannelDirectory).toHaveBeenCalledOnce();
});

test("a queued scroll notification does not fetch another page after leaving Available", async () => {
  const { account } = setup();
  account.readChannelDirectoryPage.mockResolvedValueOnce({
    items: [available],
    hasMore: true,
  });
  browse();
  await screen.findByRole("button", { name: "Load more channels" });
  const late = atEdge;
  fireEvent.click(screen.getByRole("tab", { name: "My channels" }));
  await act(async () => late());
  expect(account.readChannelDirectoryPage).toHaveBeenCalledOnce();
});
test("a lost row returns focus to the filter after cancelling", async () => {
  const { update } = setup();
  browse();
  fireEvent.click(await screen.findByRole("button", { name: "Release notes" }));
  update({ state: readState([mine, available]) });
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() =>
    expect(document.activeElement).toBe(screen.getByRole("searchbox")),
  );
});
test("a confirmed join waits for refreshed membership before navigating", async () => {
  const { choose, refresh, update, account } = setup();
  browse();
  fireEvent.click(await screen.findByRole("button", { name: "Release notes" }));
  fireEvent.click(screen.getByRole("button", { name: "Join" }));
  await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  expect(choose).not.toHaveBeenCalled();
  update({ state: { ...readState([mine, available]), status: "refreshing" } });
  expect(choose).not.toHaveBeenCalled();
  update({ state: readState([mine, available]) });
  await waitFor(() =>
    expect(choose).toHaveBeenCalledExactlyOnceWith(available.id),
  );
  expect(account.changeOwnMembership).toHaveBeenCalledOnce();
});
test("a fresh negative check permits only a second explicit join", async () => {
  const { choose, refresh, update, account } = setup();
  account.changeOwnMembership.mockResolvedValueOnce({ kind: "unconfirmed" });
  browse();
  fireEvent.click(await screen.findByRole("button", { name: "Release notes" }));
  fireEvent.click(screen.getByRole("button", { name: "Join" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Check membership" }),
  );
  await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  update({ state: readState() });
  await screen.findByText("You’re not a member of this channel.");
  expect(account.changeOwnMembership).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("button", { name: "Join" }));
  await waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
  expect(account.changeOwnMembership).toHaveBeenCalledTimes(2);
  expect(choose).not.toHaveBeenCalled();
});
test("a definitive refusal shows the Mattermost message and a lost session returns to account handling", async () => {
  const { account, choose, refresh, sessionIssue } = setup();
  account.changeOwnMembership
    .mockResolvedValueOnce({
      kind: "refused",
      refusal: {
        status: 403,
        code: "channel.permission",
        message: "This team restricts membership.",
      },
    })
    .mockResolvedValueOnce({ kind: "unauthorized" });
  browse();
  const row = await screen.findByRole("button", { name: "Release notes" });
  fireEvent.click(row);
  fireEvent.click(screen.getByRole("button", { name: "Join" }));
  await screen.findByText("This team restricts membership.");
  expect(screen.queryByRole("button", { name: "Check membership" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  fireEvent.click(row);
  fireEvent.click(screen.getByRole("button", { name: "Join" }));
  await waitFor(() =>
    expect(sessionIssue).toHaveBeenCalledExactlyOnceWith("unauthorized"),
  );
  expect(refresh).not.toHaveBeenCalled();
  expect(choose).not.toHaveBeenCalled();
});

test("confirmed membership can be saved locally without sending another join", async () => {
  const { account, choose, refresh, update } = setup();
  const retryLocal = vi.fn(async () => ({ kind: "applied" }) as const);
  account.changeOwnMembership.mockResolvedValueOnce({
    kind: "localPending",
    release: vi.fn(),
    retryLocal,
  });
  browse();
  fireEvent.click(await screen.findByRole("button", { name: "Release notes" }));
  fireEvent.click(screen.getByRole("button", { name: "Join" }));
  const finish = await screen.findByRole("button", {
    name: "Save on this device",
  });
  expect(screen.getByRole("alert").textContent).toContain(
    "You joined the channel",
  );
  expect(refresh).not.toHaveBeenCalled();
  expect(choose).not.toHaveBeenCalled();
  fireEvent.click(finish);
  await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  update({ state: readState([mine, available]) });
  await waitFor(() =>
    expect(choose).toHaveBeenCalledExactlyOnceWith(available.id),
  );
  expect(retryLocal).toHaveBeenCalledOnce();
  expect(account.changeOwnMembership).toHaveBeenCalledOnce();
});

test("closing a pending device update aborts its route and does not reread or rejoin", async () => {
  const { account, refresh } = setup();
  const retryLocal = vi.fn(async () => ({ kind: "applied" }) as const);
  account.changeOwnMembership.mockResolvedValueOnce({
    kind: "localPending",
    release: vi.fn(),
    retryLocal,
  });
  browse();
  fireEvent.click(await screen.findByRole("button", { name: "Release notes" }));
  fireEvent.click(screen.getByRole("button", { name: "Join" }));
  await screen.findByRole("button", { name: "Save on this device" });
  const signal = account.changeOwnMembership.mock.calls[0]?.[2];
  expect(signal?.aborted).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(signal?.aborted).toBe(true);
  expect(account.changeOwnMembership).toHaveBeenCalledOnce();
  expect(retryLocal).not.toHaveBeenCalled();
  expect(refresh).not.toHaveBeenCalled();
});

test.each(["applied", "superseded"] as const)(
  "after local result %s a missing newer sidebar offers another read without another join",
  async (kind) => {
    const { account, update, refresh } = setup();
    account.changeOwnMembership.mockResolvedValueOnce(
      kind === "applied" ? { kind: "applied" } : { kind: "superseded" },
    );
    browse();
    fireEvent.click(
      await screen.findByRole("button", { name: "Release notes" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Join" }));
    await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    update({ state: readState() });
    const check = await screen.findByRole("button", {
      name: "Check membership",
    });
    expect(
      within(screen.getByRole("dialog")).getByRole("status").textContent,
    ).toContain("Mattermost confirmed");
    fireEvent.click(check);
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(account.changeOwnMembership).toHaveBeenCalledOnce();
  },
);

async function advance(ms: number) {
  await act(async () => vi.advanceTimersByTimeAsync(ms));
}

test("first reads count visible time, including membership and the first page", async () => {
  vi.useFakeTimers();
  const { account, update } = setup();
  account.readChannelDirectoryPage.mockImplementation(
    () => new Promise(() => {}),
  );
  const pending = { state: { status: "loading" as const, value: null } };
  update(pending);
  await advance(999);
  expect(screen.queryByText("Loading channels…")).toBeNull();
  await advance(1);
  expect(screen.getByText("Loading channels…").getAttribute("role")).toBe(
    "status",
  );
  browse();
  await advance(600);
  update({});
  await advance(399);
  expect(screen.queryByText("Loading channels…")).toBeNull();
  await advance(1);
  expect(screen.getByText("Loading channels…")).toBeTruthy();
  update({ visible: false });
  await advance(5000);
  update({});
  expect(screen.queryByText("Loading channels…")).toBeNull();
  update({ online: false });
  expect(screen.getByText("Connect to see available channels.")).toBeTruthy();
});

test("typing continues one search wait, clearing it reveals the page immediately", async () => {
  vi.useFakeTimers();
  const { account } = setup();
  const joined = screen.getByRole("searchbox");
  fireEvent.change(joined, { target: { value: "general" } });
  await advance(5000);
  expect(account.searchChannelDirectory).not.toHaveBeenCalled();
  expect(screen.queryByText("Updating the list…")).toBeNull();
  expect(screen.queryByText("Searching…")).toBeNull();
  browse();
  await advance(0);
  const input = screen.getByRole("searchbox");
  input.focus();
  const type = (value: string) =>
    fireEvent.change(input, { target: { value } });
  account.searchChannelDirectory.mockImplementation(
    () => new Promise(() => {}),
  );
  type("rel");
  await advance(600);
  type("rele");
  await advance(399);
  expect(screen.queryByText("Searching…")).toBeNull();
  expect(screen.queryByText("No matching channels")).toBeNull();
  expect(screen.queryByText("Release notes")).toBeNull();
  await advance(1);
  const caption = screen.getByText("Searching…");
  type("release");
  expect(screen.getByText("Searching…")).toBe(caption);
  type("");
  expect(screen.queryByText("Searching…")).toBeNull();
  expect(screen.getByText("Release notes")).toBeTruthy();
  expect(account.readChannelDirectoryPage).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(input);
  account.searchChannelDirectory.mockResolvedValueOnce([]);
  type("nothing");
  await advance(100);
  expect(screen.getByText("No matching channels")).toBeTruthy();
  await advance(1000);
  expect(screen.queryByText("Searching…")).toBeNull();
});

test("only the active catalog tab reports refresh and the continuation stays in place", async () => {
  vi.useFakeTimers();
  const { account, update } = setup();
  const joined = { state: { ...readState(), status: "refreshing" as const } };
  update(joined);
  await advance(4999);
  expect(screen.queryByText("Updating the list…")).toBeNull();
  await advance(1);
  const header = screen.getByRole("banner");
  expect(within(header).getByText("Updating the list…")).toBeTruthy();
  account.readChannelDirectoryPage.mockResolvedValueOnce({
    items: [available],
    hasMore: true,
  });
  browse();
  await advance(0);
  expect(screen.queryByText("Updating the list…")).toBeNull();
  update({ visible: false });
  let finish!: () => void;
  account.readChannelDirectoryPage.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve({ items: [available], hasMore: true });
      }),
  );
  update(joined);
  const row = screen.getByText("Release notes");
  const more = screen.getByRole<HTMLButtonElement>("button", {
    name: "Load more channels",
  });
  expect(more.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(more);
  expect(fireEvent.keyDown(more, { key: "Enter" })).toBe(false);
  await advance(4999);
  expect(screen.queryByText("Updating the list…")).toBeNull();
  expect(
    document.querySelector(".panel-state--refresh:not([data-quiet])"),
  ).toBeNull();
  await advance(1);
  expect(within(header).getByText("Updating the list…")).toBeTruthy();
  expect(screen.getByText("Release notes")).toBe(row);
  expect(account.readChannelDirectoryPage).toHaveBeenCalledTimes(2);
  await act(async () => finish());
  expect(more.isConnected && !more.disabled).toBe(true);
  expect(more.hasAttribute("aria-disabled")).toBe(false);
  expect(screen.queryByText("Updating the list…")).toBeNull();
  fireEvent.click(screen.getByRole("tab", { name: "My channels" }));
  await advance(4999);
  expect(screen.queryByText("Updating the list…")).toBeNull();
  await advance(1);
  expect(within(header).getByText("Updating the list…")).toBeTruthy();
});

function browseWide() {
  // A wide header exposes the direct retry alongside the explanation.
  vi.spyOn(screen.getByRole("banner"), "offsetWidth", "get").mockReturnValue(
    800,
  );
  browse();
}

test.each(["ready", "network"] as const)(
  "withdrawing browse permission closes Available details when My channels is %s",
  async (status) => {
    const { account, update, refresh } = setup();
    account.readChannelDirectoryPage
      .mockResolvedValueOnce({ items: [available], hasMore: false })
      .mockRejectedValueOnce(Error("offline"));
    browse();
    await screen.findByRole("button", { name: "Release notes" });
    update({ visible: false });
    update({});
    const warning = await screen.findByRole("button", {
      name: "Couldn’t update channels",
    });
    fireEvent.click(warning);
    const dialog = within(screen.getByRole("dialog"));
    dialog.getByRole("button", { name: "Try again" }).focus();
    update({ canBrowse: false, state: { ...readState(), status } });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(
      status === "ready"
        ? screen.getByRole("heading", { name: "Directory" })
        : screen.getByRole("button", { name: "Couldn’t update channels" }),
    );
    expect(refresh).not.toHaveBeenCalled();
    expect(account.readChannelDirectoryPage).toHaveBeenCalledTimes(2);
  },
);

test("refreshing an empty search keeps the result, announces failures and restores retry focus", async () => {
  vi.useFakeTimers();
  const { account, update } = setup();
  browseWide();
  await advance(0);
  account.searchChannelDirectory.mockResolvedValueOnce([]);
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "other" },
  });
  await advance(100);
  update({ visible: false });
  account.searchChannelDirectory.mockRejectedValueOnce(
    new TypeError("offline"),
  );
  update({});
  await advance(0);
  const retry = screen.getByRole("button", { name: "Try again" });
  expect(
    within(screen.getByRole("banner")).getByRole("status").textContent,
  ).toContain("update");
  retry.focus();
  let finish!: () => void;
  account.searchChannelDirectory.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve([]);
      }),
  );
  fireEvent.click(retry);
  expect(document.activeElement).toBe(retry);
  expect(retry.getAttribute("aria-busy")).toBe("true");
  await advance(5000);
  expect(document.activeElement).toBe(retry);
  expect(retry.getAttribute("aria-disabled")).toBe("true");
  expect(retry.closest("[hidden], [data-quiet]")).toBeNull();
  expect(fireEvent.keyDown(retry, { key: "Enter" })).toBe(false);
  fireEvent.click(retry);
  expect(account.searchChannelDirectory).toHaveBeenCalledTimes(3);
  expect(screen.getByText("No matching channels")).toBeTruthy();
  expect(retry.textContent).toBe("Checking…");
  expect(screen.queryByText("Updating the list…")).toBeNull();
  await act(async () => finish());
  expect(screen.queryByText("Updating the list…")).toBeNull();
  expect(document.activeElement).toBe(screen.getByText("No matching channels"));
});

test("a failed directory retry restores the focused button without taking focus back from the filter", async () => {
  vi.useFakeTimers();
  const { account, update } = setup();
  browseWide();
  await advance(0);
  update({ visible: false });
  account.readChannelDirectoryPage.mockRejectedValue(new TypeError("offline"));
  update({});
  await advance(0);
  const retry = screen.getByRole("button", { name: "Try again" });
  retry.focus();
  fireEvent.click(retry);
  expect(retry.getAttribute("aria-disabled")).toBe("true");
  await advance(0);
  expect(document.activeElement).toBe(retry);
  expect(retry.hasAttribute("aria-disabled")).toBe(false);
  expect(
    within(screen.getByRole("banner")).getByRole("status").textContent,
  ).toContain("update");
  account.readChannelDirectoryPage.mockResolvedValueOnce({
    items: [available],
    hasMore: false,
  });
  fireEvent.click(retry);
  const field = screen.getByRole("searchbox");
  field.focus();
  await advance(0);
  expect(document.activeElement).toBe(field);
  expect(retry.isConnected).toBe(false);
});

async function beginAvailableRefresh(kind: string) {
  vi.useFakeTimers();
  const { account, update } = setup();
  browseWide();
  await advance(0);
  const search = kind === "search";
  if (search) {
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "release" },
    });
    await advance(100);
  }
  const read = search
    ? account.searchChannelDirectory
    : account.readChannelDirectoryPage;
  update({ visible: false });
  return { account, update, read, search };
}

test.each(["page", "search"])(
  "an automatic %s recheck preserves the warning until progress is due",
  async (kind) => {
    const { read, update } = await beginAvailableRefresh(kind);
    read.mockRejectedValueOnce(Error("offline"));
    update({});
    await advance(0);
    update({ visible: false });
    read.mockReturnValueOnce(new Promise<never>(() => {}));
    update({});
    await advance(4999);
    const warning = screen.getByRole("button", { name: "Not updated" });
    const retry = screen.getByRole("button", { name: "Try again" });
    expect(retry.getAttribute("aria-disabled")).toBe("true");
    expect(retry.hasAttribute("aria-busy")).toBe(false);
    fireEvent.click(retry);
    fireEvent.click(warning);
    const details = within(screen.getByRole("dialog"));
    expect(
      details.getByRole("heading", { name: "Couldn’t update channels" }),
    ).toBeTruthy();
    fireEvent.click(details.getByRole("button", { name: "Try again" }));
    expect(read).toHaveBeenCalledTimes(3);
    await advance(1);
    expect(retry.getAttribute("aria-busy")).toBe("true");
    expect(details.getByRole("heading", { name: "Checking…" })).toBeTruthy();
  },
);

test.each(["page", "search"])(
  "reconnect retries an interrupted %s refresh once",
  async (kind) => {
    const { account, update, read, search } = await beginAvailableRefresh(kind);
    let fail!: (error: Error) => void;
    read.mockReturnValueOnce(
      new Promise<never>((_, reject) => {
        fail = reject;
      }),
    );
    update({});
    await advance(0);
    expect(read).toHaveBeenCalledTimes(2);
    const row = screen.getByText("Release notes");
    const action = screen.getByRole("button", { name: "Release notes" });
    action.focus();
    const signal = search
      ? account.searchChannelDirectory.mock.calls[1][2]
      : account.readChannelDirectoryPage.mock.calls[1][1];
    update({ online: false });
    expect(signal?.aborted).toBe(true);
    expect(row.isConnected).toBe(true);
    update({});
    await advance(100);
    update({});
    await act(async () => fail(Error("network")));
    expect(read).toHaveBeenCalledTimes(3);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(row.isConnected).toBe(true);
    expect(document.activeElement).toBe(action);
    expect(account.changeOwnMembership).not.toHaveBeenCalled();
  },
);

test("returning online neither checks a settled page nor revives a cleared search", async () => {
  vi.useFakeTimers();
  const { account, update } = setup();
  browseWide();
  await advance(0);
  update({ online: false });
  update({});
  await advance(0);
  expect(account.readChannelDirectoryPage).toHaveBeenCalledOnce();
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "release" },
  });
  await advance(100);
  update({ visible: false });
  account.searchChannelDirectory.mockImplementationOnce(
    () => new Promise(() => {}),
  );
  update({});
  await advance(0);
  update({ online: false });
  fireEvent.click(screen.getByRole("tab", { name: "My channels" }));
  update({});
  browseWide();
  await advance(100);
  expect(account.searchChannelDirectory).toHaveBeenCalledTimes(2);
  expect(account.readChannelDirectoryPage).toHaveBeenCalledOnce();
  expect(screen.getByRole<HTMLInputElement>("searchbox").value).toBe("");
});

test.each(["page", "search"])(
  "reconnect leaves a manual %s retry to the user",
  async (kind) => {
    const { read, update } = await beginAvailableRefresh(kind);
    read.mockRejectedValueOnce(Error("network"));
    update({});
    await advance(0);
    read.mockReturnValueOnce(new Promise<never>(() => {}));
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await advance(0);
    expect(read).toHaveBeenCalledTimes(3);
    update({ online: false });
    expect(screen.getByText("Offline · Team").closest("header")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    update({});
    await advance(100);
    expect(read).toHaveBeenCalledTimes(3);
    const again = screen.getByRole("button", { name: "Try again" });
    expect(again.closest("header")).toBeTruthy();
    fireEvent.click(again);
    await advance(0);
    expect(read).toHaveBeenCalledTimes(4);
    expect(screen.getByText("Release notes")).toBeTruthy();
  },
);

test.each(["page", "refresh"])(
  "separate retries survive reentry and recover the %s first",
  async (first) => {
    const { account, update } = setup();
    const next = room("d", "Design");
    const read = account.readChannelDirectoryPage;
    read
      .mockResolvedValueOnce({ items: [available], hasMore: true })
      .mockRejectedValueOnce(Error("offline"))
      .mockRejectedValueOnce(Error("offline"))
      .mockImplementation(async ({ page }) => ({
        items: page ? [next] : [available],
        hasMore: !page,
      }));
    browseWide();
    await screen.findByRole("button", { name: "Load more channels" });
    await act(async () => atEdge());
    update({ visible: false });
    update({});
    const lower = await screen.findByRole("button", {
      name: "Try again loading more channels",
    });
    const upper = screen.getByRole("button", {
      name: "Try again updating channels",
    });
    await act(async () => atEdge());
    expect(read).toHaveBeenCalledTimes(3);
    const retry = first === "page" ? lower : upper;
    retry.focus();
    await act(async () => {
      fireEvent.click(retry);
      fireEvent.click(retry);
    });
    expect(read).toHaveBeenCalledTimes(4);
    if (first === "page") {
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Design" }),
      );
      const added = screen.getByRole("button", { name: "Design" });
      expect(fireEvent.keyDown(added, { key: "Enter", repeat: true })).toBe(
        false,
      );
      fireEvent.click(upper);
    } else {
      expect(lower.isConnected).toBe(true);
      fireEvent.click(lower);
    }
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(screen.getByText("Design")).toBeTruthy();
    expect(read.mock.calls.map(([q]) => q.page)).toEqual(
      first === "page" ? [0, 1, 0, 1, 0, 1] : [0, 1, 0, 0, 1],
    );
    expect(account.changeOwnMembership).not.toHaveBeenCalled();
  },
);

test("a failed refresh leaves an explicit continuation without resuming the observer", async () => {
  const { account, update } = setup();
  const read = account.readChannelDirectoryPage;
  read
    .mockResolvedValueOnce({ items: [available], hasMore: true })
    .mockRejectedValueOnce(Error("offline"))
    .mockResolvedValueOnce({ items: [room("d", "Design")], hasMore: false });
  browseWide();
  await screen.findByRole("button", { name: "Load more channels" });
  update({ visible: false });
  update({});
  const top = await screen.findByRole("button", { name: "Try again" });
  await act(async () => atEdge());
  expect(read).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByRole("button", { name: "Load more channels" }));
  await screen.findByRole("button", { name: "Design" });
  expect(read.mock.calls.map(([q]) => q.page)).toEqual([0, 0, 1]);
  expect(top.isConnected).toBe(true);
});

test("a page retry respects a later move to the filter", async () => {
  const { account } = setup();
  const read = account.readChannelDirectoryPage;
  read
    .mockResolvedValueOnce({ items: [available], hasMore: true })
    .mockRejectedValueOnce(Error("offline"))
    .mockResolvedValueOnce({ items: [room("d", "Design")], hasMore: false });
  browseWide();
  await screen.findByRole("button", { name: "Load more channels" });
  await act(async () => atEdge());
  const retry = screen.getByRole("button", { name: "Try again" });
  retry.focus();
  fireEvent.click(retry);
  const filter = screen.getByRole("searchbox");
  filter.focus();
  await screen.findByRole("button", { name: "Design" });
  expect(document.activeElement).toBe(filter);
});

test.each([true, false])(
  "a confirmed list retry can focus a new channel without following focus to the filter (moved %s)",
  async (moved) => {
    const { account, update } = setup();
    const read = account.readChannelDirectoryPage;
    read
      .mockResolvedValueOnce({ items: [available], hasMore: true })
      .mockRejectedValueOnce(Error("offline"))
      .mockRejectedValueOnce(Error("offline"))
      .mockResolvedValueOnce({
        items: [available, room("d", "Design")],
        hasMore: true,
      });
    browseWide();
    await screen.findByRole("button", { name: "Load more channels" });
    await act(async () => atEdge());
    update({ visible: false });
    update({});
    const retry = await screen.findByRole("button", {
      name: /updating channels/,
    });
    const edge = screen.getByRole("button", { name: /loading more channels/ });
    for (const action of [retry, edge]) {
      expect(action.getAttribute("aria-label")).toContain(action.textContent);
      expect(fireEvent.keyDown(action, { key: "Enter", repeat: true })).toBe(
        false,
      );
    }
    retry.focus();
    fireEvent.click(retry);
    const field = screen.getByRole("searchbox");
    if (moved) field.focus();
    const added = await screen.findByRole("button", { name: "Design" });
    expect(document.activeElement).toBe(moved ? field : added);
    expect(fireEvent.keyDown(added, { key: "Enter", repeat: true })).toBe(
      false,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(account.changeOwnMembership).not.toHaveBeenCalled();
  },
);

function showDirectoryRows() {
  // jsdom gives rows zero height. Put the viewport edge above both rows.
  vi.spyOn(
    screen
      .getByRole("region", { name: "Available" })
      .closest(".directory-scroll") as HTMLElement,
    "getBoundingClientRect",
  ).mockReturnValue(new DOMRect(0, -1, 400, 300));
}

test("a search refresh keeps focus on its original visible match", async () => {
  vi.useFakeTimers();
  const { account, update } = setup();
  browseWide();
  await advance(0);
  account.searchChannelDirectory.mockResolvedValueOnce([available]);
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "release" },
  });
  await advance(100);
  showDirectoryRows();
  update({ visible: false });
  account.searchChannelDirectory.mockRejectedValueOnce(TypeError("offline"));
  update({});
  await advance(0);
  const retry = screen.getByRole("button", { name: "Try again" });
  account.searchChannelDirectory.mockResolvedValueOnce([
    available,
    room("x", "Release two"),
  ]);
  retry.focus();
  fireEvent.click(retry);
  await advance(0);
  expect(screen.getByRole("button", { name: "Release two" })).toBeTruthy();
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Release notes" }),
  );
});

test("a refresh retry lets the browser reveal the focused channel beyond the first screen", async () => {
  const { account, update } = setup();
  const items = Array.from({ length: 40 }, (_, i) =>
    room(String(i).padStart(2, "0"), "Channel " + i),
  );
  account.readChannelDirectoryPage
    .mockResolvedValueOnce({ items, hasMore: false })
    .mockRejectedValueOnce(TypeError("offline"))
    .mockResolvedValueOnce({ items: [...items, available], hasMore: false });
  browseWide();
  await screen.findByText("Channel 39");
  update({ visible: false });
  update({});
  const retry = await screen.findByRole("button", { name: "Try again" });
  retry.focus();
  const focus = vi.spyOn(HTMLElement.prototype, "focus");
  try {
    fireEvent.click(retry);
    const added = await screen.findByRole("button", { name: "Release notes" });
    expect(document.activeElement).toBe(added);
    expect(
      focus.mock.calls[focus.mock.contexts.indexOf(added)]?.[0]?.preventScroll,
    ).not.toBe(true);
  } finally {
    focus.mockRestore();
  }
});

test("returning again keeps both failed reads visible until the replacement finishes", async () => {
  const { account, update } = setup();
  let finish!: () => void;
  const read = account.readChannelDirectoryPage;
  const page = { items: [available], hasMore: true };
  read
    .mockResolvedValueOnce(page)
    .mockRejectedValueOnce(Error("offline"))
    .mockRejectedValueOnce(Error("offline"))
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () =>
            resolve({ ...page, items: [available, room("d", "Design")] });
        }),
    );
  browseWide();
  await screen.findByRole("button", { name: "Load more channels" });
  await act(async () => atEdge());
  update({ visible: false });
  update({});
  await screen.findByRole("button", { name: /updating channels/ });
  update({ visible: false });
  update({});
  await waitFor(() => expect(read).toHaveBeenCalledTimes(4));
  const top = screen.getByRole("button", { name: /updating channels/ });
  const edge = screen.getByRole("button", { name: /loading more channels/ });
  expect(top.getAttribute("aria-disabled")).toBe("true");
  expect(top.hasAttribute("aria-busy")).toBe(false);
  showDirectoryRows();
  top.focus();
  fireEvent.click(top);
  fireEvent.click(edge);
  await act(async () => finish());
  expect(read).toHaveBeenCalledTimes(4);
  expect(screen.getByRole("button", { name: "Design" })).toBeTruthy();
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Release notes" }),
  );
  expect(
    screen.queryByRole("button", { name: /updating channels/ }),
  ).toBeNull();
  expect(screen.getByRole("button", { name: "Try again" })).toBe(edge);
});

test.each(["back", "stay", "end", "failure"])(
  "a slow page retry keeps its keyboard position (%s)",
  async (mode) => {
    const { account } = setup();
    let finish!: () => void;
    const read = account.readChannelDirectoryPage;
    read
      .mockResolvedValueOnce({ items: [available], hasMore: true })
      .mockRejectedValueOnce(Error("offline"))
      .mockImplementationOnce(
        () =>
          new Promise((resolve, reject) => {
            finish = () =>
              mode === "failure"
                ? reject(Error("offline"))
                : resolve({
                    items: [room("d", "Design")],
                    hasMore: mode !== "end",
                  });
          }),
      );
    browseWide();
    await screen.findByRole("button", { name: "Load more channels" });
    await act(async () => atEdge());
    const retry = screen.getByRole("button", { name: "Try again" });
    retry.focus();
    fireEvent.click(retry);
    await waitFor(() => expect(read).toHaveBeenCalledTimes(3));
    expect(document.activeElement).toBe(retry);
    expect(retry.getAttribute("aria-disabled")).toBe("true");
    expect(retry.getAttribute("aria-busy")).toBe("true");
    expect(fireEvent.keyDown(retry, { key: "Enter", repeat: true })).toBe(
      false,
    );
    fireEvent.click(retry);
    const previous = screen.getByRole("button", { name: "Release notes" });
    if (mode === "back") previous.focus();
    await act(async () => finish());
    expect(read).toHaveBeenCalledTimes(3);
    expect(document.activeElement).toBe(
      mode === "back"
        ? previous
        : mode === "failure"
          ? retry
          : screen.getByRole("button", { name: "Design" }),
    );
  },
);

test.each(["page", "refresh"])(
  "a pointer retry of the %s never jumps to an added row",
  async (kind) => {
    const { account, update } = setup();
    account.readChannelDirectoryPage
      .mockResolvedValueOnce({ items: [available], hasMore: true })
      .mockRejectedValueOnce(Error("offline"))
      .mockResolvedValueOnce({
        items: [available, room("d", "Design")],
        hasMore: false,
      });
    browseWide();
    await screen.findByRole("button", { name: "Load more channels" });
    if (kind === "page") await act(async () => atEdge());
    else {
      update({ visible: false });
      update({});
    }
    const retry = await screen.findByRole("button", { name: "Try again" });
    showDirectoryRows();
    retry.focus();
    fireEvent.click(retry, { detail: 1 });
    await screen.findByRole("button", { name: "Design" });
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Release notes" }),
    );
  },
);

test("reconnect resumes an interrupted first-page retry exactly once", async () => {
  vi.useFakeTimers();
  const { account, update } = setup();
  const read = account.readChannelDirectoryPage;
  read
    .mockRejectedValueOnce(Error("network"))
    .mockReturnValueOnce(new Promise<never>(() => {}));
  browse();
  await advance(0);
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await advance(0);
  update({ online: false });
  expect(read.mock.calls[1][1]?.aborted).toBe(true);
  update({});
  await advance(100);
  expect(read.mock.calls.map(([query]) => query.page)).toEqual([0, 0, 0]);
  expect(screen.getByText("Release notes")).toBeTruthy();
});

test.each(["Available", "My channels"])(
  "%s retries only the missing membership read and preserves keyboard focus",
  async (tab) => {
    const { account, update, refresh } = setup();
    const failed = { value: null, status: "storage" } as const;
    update({ state: failed, online: false });
    if (tab === "Available") browse();
    const retry = screen.getByRole("button", { name: "Try again" });
    retry.focus();
    fireEvent.click(retry);
    expect(refresh).toHaveBeenCalledOnce();
    update({ state: { value: null, status: "refreshing" } });
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    update({ state: { value: null, status: "network" } });
    const again = screen.getByRole("button", { name: "Try again" });
    expect(document.activeElement).toBe(again);
    expect(fireEvent.keyDown(again, { key: "Enter", repeat: true })).toBe(
      false,
    );
    fireEvent.click(again);
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(account.readChannelDirectoryPage).not.toHaveBeenCalled();
    expect(account.searchChannelDirectory).not.toHaveBeenCalled();
    update({ state: { value: null, status: "loading" } });
    const region = screen.getByRole("region", { name: tab });
    update({});
    expect(document.activeElement).toBe(region);
    if (tab === "Available") {
      await screen.findByRole("button", { name: "Release notes" });
      expect(screen.queryByRole("button", { name: "General" })).toBeNull();
    }
    expect(account.changeOwnMembership).not.toHaveBeenCalled();
  },
);

test("a missing membership retry never follows the user to another tab or survives denial", async () => {
  const { update, account } = setup();
  update({ state: { value: null, status: "offline" }, online: false });
  browse();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  update({ state: { value: null, status: "network" } });
  const retry = screen.getByRole("button", { name: "Try again" });
  retry.focus();
  fireEvent.click(retry);
  update({ state: { value: null, status: "refreshing" } });
  const joined = screen.getByRole("tab", { name: "My channels" });
  joined.focus();
  fireEvent.click(joined);
  update({ state: { value: null, status: "network" } });
  expect(document.activeElement).toBe(joined);
  update({ state: { value: null, status: "forbidden" } });
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  expect(account.readChannelDirectoryPage).not.toHaveBeenCalled();
});

test("a completed membership read without a snapshot is recoverable on both tabs", async () => {
  const { update, account } = setup();
  update({ state: { value: null, status: "ready" } });
  for (const tab of ["My channels", "Available"]) {
    fireEvent.click(screen.getByRole("tab", { name: tab }));
    expect(screen.getByRole("alert").textContent).toContain(
      "no saved channel list",
    );
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  }
  expect(account.readChannelDirectoryPage).not.toHaveBeenCalled();
});

test.each(["search", "join"])(
  "membership recovery discards a pending %s",
  async (action) => {
    const { account, update } = setup();
    browse();
    const channel = await screen.findByRole("button", {
      name: "Release notes",
    });
    if (action === "search") {
      account.searchChannelDirectory.mockImplementationOnce(
        () => new Promise(() => {}),
      );
      fireEvent.change(screen.getByRole("searchbox"), {
        target: { value: "release" },
      });
      await waitFor(() =>
        expect(account.searchChannelDirectory).toHaveBeenCalledOnce(),
      );
    } else {
      fireEvent.click(channel);
      await screen.findByRole("dialog");
    }
    update({ state: { value: null, status: "storage" } });
    const retry = screen.getByRole("button", { name: "Try again" });
    retry.focus();
    fireEvent.click(retry);
    update({ state: { value: null, status: "refreshing" } });
    update({});
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole<HTMLInputElement>("searchbox").value).toBe("");
    expect(document.activeElement).toBe(
      screen.getByRole("region", { name: "Available" }),
    );
    expect(account.changeOwnMembership).not.toHaveBeenCalled();
    if (action === "search") {
      expect(account.searchChannelDirectory.mock.calls[0][2]?.aborted).toBe(
        true,
      );
      expect(account.searchChannelDirectory).toHaveBeenCalledOnce();
    }
  },
);

test("a public catalog refusal takes precedence over missing membership", async () => {
  const { account, update } = setup();
  account.readChannelDirectoryPage.mockRejectedValueOnce(
    new ResponseError(new Response(null, { status: 403 })),
  );
  browse();
  await screen.findByText("No access");
  for (const status of ["loading", "storage"] as const) {
    update({ state: { value: null, status } });
    expect(screen.getByText("No access")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  }
});

test("the compact Available warning retries only the current public list", async () => {
  const { account, update, refresh } = setup();
  const read = account.readChannelDirectoryPage;
  read
    .mockResolvedValueOnce({ items: [available], hasMore: true })
    .mockRejectedValueOnce(TypeError("offline"))
    .mockRejectedValueOnce(TypeError("offline"))
    .mockResolvedValueOnce({
      items: [available, room("x", "Design")],
      hasMore: true,
    });
  browse();
  await screen.findByText("Release notes");
  await act(async () => atEdge());
  update({ visible: false });
  update({});
  const opener = await screen.findByRole("button", {
    name: "Couldn’t update channels",
  });
  expect(opener.closest("header")).toBeTruthy();
  const edge = screen.getByRole("button", {
    name: "Try again loading more channels",
  });
  fireEvent.click(opener);
  const dialog = screen.getByRole("dialog");
  expect(read).toHaveBeenCalledTimes(3);
  const retry = within(dialog).getByRole("button", { name: "Try again" });
  retry.focus();
  fireEvent.click(retry);
  const added = await screen.findByRole("button", { name: "Design" });
  expect(document.activeElement).toBe(added);
  expect(edge.isConnected).toBe(true);
  expect(dialog.isConnected).toBe(false);
  expect(read.mock.calls.map(([q]) => q.page)).toEqual([0, 1, 0, 0]);
  expect(refresh).not.toHaveBeenCalled();
  edge.focus();
  update({ online: false });
  expect(edge.isConnected).toBe(true);
  expect(document.activeElement).toBe(edge);
  expect(edge.getAttribute("aria-disabled")).toBe("true");
  expect(fireEvent.keyDown(edge, { key: " " })).toBe(false);
  fireEvent.click(edge);
  expect(read).toHaveBeenCalledTimes(4);
  expect(screen.getByText("Offline · Team")).toBeTruthy();
  update({});
  expect(document.activeElement).toBe(edge);
  expect(edge.hasAttribute("aria-disabled")).toBe(false);
  expect(read).toHaveBeenCalledTimes(4);
});

test("a compact refresh action cannot outlive its Available search", async () => {
  const { account, update } = setup();
  browse();
  await screen.findByText("Release notes");
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "abc" } });
  await waitFor(() =>
    expect(account.searchChannelDirectory).toHaveBeenCalledOnce(),
  );
  update({ visible: false });
  account.searchChannelDirectory.mockRejectedValueOnce(TypeError("offline"));
  update({});
  fireEvent.click(
    await screen.findByRole("button", { name: "Couldn’t update channels" }),
  );
  expect(screen.getByRole("dialog")).toBeTruthy();
  update({ online: false });
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(screen.getByRole("tab", { name: "My channels" }));
  update({});
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Couldn’t update channels" }),
  ).toBeNull();
  expect(account.searchChannelDirectory).toHaveBeenCalledTimes(2);
});

test.each([
  ["offline", "pointer"],
  ["refresh", "pointer"],
  ["offline", "touch"],
])(
  "a page retry press started during %s with %s needs a new activation after recovery",
  async (reason, input) => {
    const down =
      input === "touch" ? fireEvent.touchStart : fireEvent.pointerDown;
    function release(edge: HTMLElement) {
      if (input === "touch") {
        fireEvent.touchEnd(edge);
        fireEvent.mouseDown(edge);
        fireEvent.mouseUp(edge);
      } else fireEvent.pointerUp(edge);
    }
    const { account, update } = setup();
    const read = account.readChannelDirectoryPage;
    const page = { items: [available], hasMore: true };
    read
      .mockResolvedValueOnce(page)
      .mockRejectedValueOnce(TypeError("offline"));
    browse();
    await screen.findByText("Release notes");
    await act(async () => atEdge());
    await screen.findByRole("button", { name: "Try again" });
    let finish = () => {};
    if (reason === "offline") update({ online: false });
    else {
      read.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = () => resolve(page);
          }),
      );
      update({ visible: false });
      update({});
    }
    const edge = await screen.findByRole("button", { name: "Try again" });
    await waitFor(() =>
      expect(edge.getAttribute("aria-disabled")).toBe("true"),
    );
    down(edge);
    if (reason === "offline") update({});
    else
      await act(async () => {
        finish();
      });
    expect(edge.hasAttribute("aria-disabled")).toBe(false);
    const before = read.mock.calls.length;
    release(edge);
    await act(async () => {
      fireEvent.click(edge, { detail: 1 });
    });
    expect(read).toHaveBeenCalledTimes(before);
    read.mockResolvedValueOnce({ items: [], hasMore: false });
    down(edge);
    release(edge);
    await act(async () => {
      fireEvent.click(edge, { detail: 1 });
    });
    expect(read).toHaveBeenCalledTimes(before + 1);
    expect(read.mock.calls.at(-1)?.[0].page).toBe(1);
  },
);

test("a held header retry cannot switch from Available to My channels on loss of access", async () => {
  const { account, update, refresh } = setup();
  account.readChannelDirectoryPage
    .mockResolvedValueOnce({ items: [available], hasMore: false })
    .mockRejectedValueOnce(Error("offline"));
  browseWide();
  await screen.findByRole("button", { name: "Release notes" });
  update({ visible: false });
  update({});
  const original = await screen.findByRole("button", { name: "Try again" });
  original.focus();
  fireEvent.pointerDown(original);
  update({ canBrowse: false, state: { ...readState(), status: "network" } });
  const replacement = await screen.findByRole("button", {
    name: "Retry channel update",
  });
  fireEvent.pointerUp(replacement);
  fireEvent.click(original, { detail: 1 });
  expect(refresh).not.toHaveBeenCalled();
  expect(original.isConnected).toBe(false);
  expect(document.activeElement).toBe(replacement);
  fireEvent.click(replacement, { detail: 0 });
  expect(refresh).toHaveBeenCalledOnce();
});
