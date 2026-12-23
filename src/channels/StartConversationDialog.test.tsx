import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { Configuration, ResponseError } from "../../vendor/mattermost/index.js";
import "./workspace-dom.test-utils.ts";
import { channelProfile } from "../mattermost/channel-profiles.ts";
import { readConversationRecipients } from "../mattermost/conversation-recipients.ts";
import type { TeamSidebar } from "../mattermost/team-sidebar.ts";
import { workspacePreferences } from "../mattermost/workspace-preferences.ts";
import { StartConversationDialog } from "./StartConversationDialog.tsx";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { useWorkspaceQuickSwitch } from "./WorkspaceQuickSwitch.tsx";
import type { WorkspaceRead } from "./workspace-data.ts";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const person = (i: number) =>
  channelProfile({
    id: String(i).padStart(26, "a"),
    username: `person-${i}`,
    deleteAt: 0,
  });
const own = person(0),
  peers = Array.from({ length: 9 }, (_, i) => person(i + 1));
function room(
  id: string,
  kind: "D" | "G",
  name: string,
): TeamSidebar["data"]["channels"][number] {
  return {
    id,
    kind,
    name,
    displayName: "",
    header: "",
    purpose: "",
    deleteAt: 0,
    createAt: 1,
    muted: false,
    lastPostAt: 0,
    lastRootPostAt: 0,
    totalMsgCount: 0,
    totalMsgCountRoot: 0,
    lastViewedAt: 0,
    msgCount: 0,
    msgCountRoot: 0,
    mentionCount: 0,
    mentionCountRoot: 0,
    urgentMentionCount: 0,
  };
}
type Account = Pick<
  WorkspaceConnection,
  "readConversationRecipients" | "openRecipientConversation"
>;
function setup() {
  const account: Account = {
    readConversationRecipients: vi
      .fn<Account["readConversationRecipients"]>()
      .mockResolvedValue({ profiles: [own, ...peers], nextPage: null }),
    openRecipientConversation: vi.fn<Account["openRecipientConversation"]>(),
  };
  const snapshot: TeamSidebar = {
    selectedChannel: null,
    data: { categories: [], channels: [] },
  };
  const props = {
    account,
    userId: own.id,
    teamId: "t".repeat(26),
    language: "en" as const,
    format: "username" as const,
    online: true,
    directory: {
      status: "ready",
      value: snapshot,
    } as WorkspaceRead<TeamSidebar>,
    refresh: vi.fn(),
    choose: vi.fn(),
    dismiss: vi.fn(),
    sessionIssue: vi.fn(),
  };
  return props;
}
const submit = () =>
  screen.getByRole<HTMLButtonElement>("button", { name: "Open conversation" });
const tick = (name: string) =>
  screen.getByRole<HTMLInputElement>("checkbox", {
    name: new RegExp(`${name}(?: |$)`),
  });

function groupSetup() {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  const props = setup();
  const origin = {
    id: "g".repeat(26),
    read: vi
      .fn<WorkspaceConnection["readPrivateConversationRoster"]>()
      .mockResolvedValue({ kind: "G", profiles: peers.slice(0, 2) }),
  };
  return { ...props, origin };
}

test("a phone leaves search unfocused when the group opens and after roster retry", async () => {
  const p = groupSetup();
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(max-width: 740px)",
  }));
  p.origin.read.mockRejectedValueOnce(new TypeError("Incomplete profiles"));
  render(<StartConversationDialog {...p} />);
  const search = screen.getByRole("searchbox");
  expect(document.activeElement).not.toBe(search);
  fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
  await screen.findByText("Same people · this conversation");
  expect(document.activeElement).toBe(
    screen.getByRole("region", { name: "Recipients" }),
  );
});

test("waits for a complete roster, retries only the read and keeps selected peers visible during search", async () => {
  const p = groupSetup();
  const firstRead = deferred<void>();
  const second = { ...peers[1], deleteAt: 10 };
  p.origin.read
    .mockImplementationOnce(async () => {
      await firstRead.promise;
      throw new TypeError("Incomplete profiles");
    })
    .mockResolvedValue({ kind: "G", profiles: [peers[0], second] });
  vi.mocked(p.account.readConversationRecipients).mockResolvedValue({
    profiles: [own, peers[2]],
    activity: [second],
    nextPage: null,
  });
  render(<StartConversationDialog {...p} />);
  const query = screen.getByRole<HTMLInputElement>("searchbox");
  expect(query.getAttribute("aria-disabled")).toBe("true");
  expect(screen.queryAllByRole("checkbox")).toEqual([]);
  expect(p.account.readConversationRecipients).not.toHaveBeenCalled();
  await act(async () => firstRead.resolve());
  const retry = await screen.findByRole("button", { name: "Retry" });
  expect(document.activeElement).toBe(retry);
  fireEvent.click(submit());
  expect(p.account.openRecipientConversation).not.toHaveBeenCalled();
  fireEvent.click(retry);
  await screen.findByText("Same people · this conversation");
  expect(p.origin.read.mock.calls).toEqual([
    [p.origin.id, expect.any(AbortSignal)],
    [p.origin.id, expect.any(AbortSignal)],
  ]);
  expect(document.activeElement).toBe(query);
  expect(tick("person-1").checked).toBe(true);
  expect(tick("person-2").checked).toBe(true);
  expect(screen.queryByRole("checkbox", { name: /you/ })).toBeNull();
  fireEvent.change(query, { target: { value: "person-3" } });
  expect(tick("person-1").checked).toBe(true);
  fireEvent.click(tick("person-2"));
  expect(screen.queryByRole("checkbox", { name: "person-2" })).toBeNull();
  expect(tick("person-1").checked).toBe(true);
  expect(p.account.openRecipientConversation).not.toHaveBeenCalled();
});

test.each([false, true])(
  "return with an unchanged group (empty %s) uses no create or directory write",
  async (empty) => {
    const p = groupSetup();
    if (empty) p.origin.read.mockResolvedValue({ kind: "G", profiles: [] });
    render(<StartConversationDialog {...p} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Return to the conversation" }),
    );
    expect(p.dismiss).toHaveBeenCalledOnce();
    expect(p.choose).not.toHaveBeenCalled();
    expect(p.refresh).not.toHaveBeenCalled();
    expect(p.account.openRecipientConversation).not.toHaveBeenCalled();
  },
);

test("group access denial keeps any names and search out of the picker", async () => {
  const p = groupSetup();
  p.origin.read.mockRejectedValue(
    new ResponseError(new Response(null, { status: 403 })),
  );
  render(<StartConversationDialog {...p} />);
  await screen.findByText("You don't have access to this conversation");
  const close = screen.getByRole("button", { name: "Close" });
  expect(screen.getAllByRole("button")).toEqual([close]);
  expect(screen.queryByRole("searchbox")).toBeNull();
  expect(screen.queryAllByRole("checkbox")).toEqual([]);
  expect(document.activeElement).toBe(close);
  fireEvent.click(close);
  expect(p.dismiss).toHaveBeenCalledOnce();
  expect(p.account.readConversationRecipients).not.toHaveBeenCalled();
});

test("a group closed during its write ignores a late successful response", async () => {
  const p = groupSetup();
  const response =
    deferred<Awaited<ReturnType<Account["openRecipientConversation"]>>>();
  vi.mocked(p.account.openRecipientConversation).mockReturnValue(
    response.promise,
  );
  const view = render(<StartConversationDialog {...p} />);
  fireEvent.click(await screen.findByRole("checkbox", { name: "person-3" }));
  fireEvent.click(submit());
  const [ids, signal] = vi.mocked(p.account.openRecipientConversation).mock
    .calls[0];
  expect(ids).toEqual(peers.slice(0, 3).map(({ id }) => id));
  view.unmount();
  expect(signal?.aborted).toBe(true);
  await act(async () =>
    response.resolve({
      kind: "applied",
      channelId: "z".repeat(26),
      channelKind: "G",
    }),
  );
  expect(p.choose).not.toHaveBeenCalled();
  expect(p.refresh).not.toHaveBeenCalled();
});

test("a refused group creation keeps the chosen roster and explains the refusal", async () => {
  const p = groupSetup();
  vi.mocked(p.account.openRecipientConversation).mockResolvedValue({
    kind: "refused",
    refusal: {
      status: 403,
      code: "fixture.denied",
      message: "Group restricted.",
    },
  });
  render(<StartConversationDialog {...p} />);
  fireEvent.click(await screen.findByRole("checkbox", { name: "person-3" }));
  fireEvent.click(submit());
  await screen.findByText(
    "Couldn’t create the conversation: Group restricted.",
  );
  expect(tick("person-1").checked).toBe(true);
  expect(tick("person-2").checked).toBe(true);
  expect(tick("person-3").checked).toBe(true);
  expect(p.refresh).not.toHaveBeenCalled();
  expect(p.account.openRecipientConversation).toHaveBeenCalledOnce();
});

test("keeps selections outside the search or page and enforces seven peers or self alone", async () => {
  const p = setup();
  vi.mocked(p.account.readConversationRecipients).mockImplementation(
    async (_team, q) =>
      q.kind === "search"
        ? { profiles: [peers[8]], nextPage: null }
        : q.page === 0
          ? { profiles: [own, ...peers.slice(0, 4)], nextPage: 1 }
          : { profiles: peers.slice(4), nextPage: null },
  );
  vi.mocked(p.account.openRecipientConversation).mockResolvedValue({
    kind: "refused",
    refusal: {
      status: 403,
      code: "denied",
      message: "Private group restricted",
    },
  });
  render(<StartConversationDialog {...p} />);
  await screen.findByRole("checkbox", { name: /^person-1(?: |$)/ });
  expect(submit().getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(tick("person-0"));
  expect(tick("person-1").getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(tick("person-0"));
  for (const i of [1, 2, 3, 4]) fireEvent.click(tick(`person-${i}`));
  expect(tick("person-0").getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "Show more" }));
  await screen.findByRole("checkbox", { name: /^person-5(?: |$)/ });
  for (const i of [5, 6]) fireEvent.click(tick(`person-${i}`));
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: " @nine " },
  });
  fireEvent.click(
    await screen.findByRole("checkbox", { name: /^person-9(?: |$)/ }),
  );
  expect(screen.getByText("7 of 7 selected · limit reached")).toBeTruthy();
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "" } });
  expect(
    screen
      .getAllByRole("checkbox")
      .slice(0, 7)
      .map((item) => item.getAttribute("aria-label")),
  ).toEqual([1, 2, 3, 4, 5, 6, 9].map((i) => `person-${i}`));
  await screen.findByRole("checkbox", { name: /^person-1(?: |$)/ });
  fireEvent.click(screen.getByRole("button", { name: "Show more" }));
  await screen.findByRole("checkbox", { name: /^person-8(?: |$)/ });
  expect(tick("person-8").getAttribute("aria-disabled")).toBe("true");
  expect(tick("person-9").checked).toBe(true);
  fireEvent.click(submit());
  expect((await screen.findByRole("alert")).textContent).toContain(
    "Private group restricted",
  );
  expect(p.account.openRecipientConversation).toHaveBeenCalledWith(
    [1, 2, 3, 4, 5, 6, 9].map((i) => person(i).id),
    expect.any(AbortSignal),
  );
  expect(tick("person-9").checked).toBe(true);
  expect(p.choose).not.toHaveBeenCalled();
});
test("drops the previous query and cancelled opening even when both requests ignore abort", async () => {
  const p = setup(),
    late =
      deferred<Awaited<ReturnType<Account["readConversationRecipients"]>>>(),
    opened =
      deferred<Awaited<ReturnType<Account["openRecipientConversation"]>>>();
  vi.mocked(p.account.readConversationRecipients).mockImplementation(
    async (_team, q) =>
      q.kind === "page"
        ? late.promise
        : { profiles: [peers[1]], nextPage: null },
  );
  vi.mocked(p.account.openRecipientConversation).mockReturnValue(
    opened.promise,
  );
  const view = render(<StartConversationDialog {...p} />);
  const old = vi.mocked(p.account.readConversationRecipients).mock.calls[0][2];
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "@new" },
  });
  expect(old?.aborted).toBe(true);
  const second = await screen.findByRole("checkbox", {
    name: /^person-2(?: |$)/,
  });
  await act(async () => late.resolve({ profiles: [own], nextPage: null }));
  expect(
    screen.queryByRole("checkbox", { name: /^person-0(?: |$)/ }),
  ).toBeNull();
  fireEvent.click(second);
  fireEvent.click(submit());
  fireEvent.click(submit());
  expect(p.account.openRecipientConversation).toHaveBeenCalledOnce();
  const signal = vi.mocked(p.account.openRecipientConversation).mock
    .calls[0][1];
  view.unmount();
  expect(signal?.aborted).toBe(true);
  await act(async () =>
    opened.resolve({
      kind: "applied",
      channelId: "g".repeat(26),
      channelKind: "D",
    }),
  );
  expect(p.refresh).not.toHaveBeenCalled();
  expect(p.choose).not.toHaveBeenCalled();
});
test("retries a failed sidebar read without a second creation, matching active ID and channel kind", async () => {
  const p = setup(),
    id = "g".repeat(26);
  const result = { kind: "applied", channelId: id, channelKind: "D" } as const;
  vi.mocked(p.account.openRecipientConversation).mockResolvedValue(result);
  const view = render(<StartConversationDialog {...p} />);
  fireEvent.click(
    await screen.findByRole("checkbox", { name: /^person-0(?: |$)/ }),
  );
  fireEvent.click(submit());
  await waitFor(() => expect(p.refresh).toHaveBeenCalledOnce());
  view.rerender(
    <StartConversationDialog
      {...p}
      directory={{ status: "network", value: null }}
    />,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Retry opening" }));
  const destination = room(id, "D", `${own.id}__${own.id}`);
  for (const wrong of [
    { ...destination, kind: "G" },
    { ...destination, deleteAt: 20 },
    { ...destination, id: "p".repeat(26) },
  ]) {
    view.rerender(
      <StartConversationDialog
        {...p}
        directory={{
          status: "ready",
          value: {
            selectedChannel: null,
            data: { channels: [wrong], categories: [] },
          },
        }}
      />,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Retry opening" }),
    );
    expect(p.choose).not.toHaveBeenCalled();
  }
  view.rerender(
    <StartConversationDialog
      {...p}
      directory={{
        status: "ready",
        value: {
          selectedChannel: null,
          data: { channels: [destination], categories: [] },
        },
      }}
    />,
  );
  await waitFor(() => expect(p.choose).toHaveBeenCalledWith(destination));
  expect(p.account.openRecipientConversation).toHaveBeenCalledExactlyOnceWith(
    [own.id],
    expect.any(AbortSignal),
  );
});
test("opens the same group confirmed by the server after selecting in either order", async () => {
  const p = setup();
  const group = room("g".repeat(26), "G", "group-room");
  vi.mocked(p.account.openRecipientConversation).mockResolvedValue({
    kind: "applied",
    channelId: group.id,
    channelKind: "G",
  });
  const directory: WorkspaceRead<TeamSidebar> = {
    status: "ready",
    value: {
      selectedChannel: null,
      data: { channels: [group], categories: [] },
    },
  };
  for (const [index, order] of [
    [1, 2],
    [2, 1],
  ].entries()) {
    const view = render(
      <StartConversationDialog {...p} directory={directory} />,
    );
    for (const i of order)
      fireEvent.click(
        await screen.findByRole("checkbox", { name: `person-${i}` }),
      );
    fireEvent.click(submit());
    await waitFor(() => expect(p.choose).toHaveBeenCalledTimes(index + 1));
    expect(p.account.openRecipientConversation).toHaveBeenNthCalledWith(
      index + 1,
      order.map((i) => person(i).id),
      expect.any(AbortSignal),
    );
    view.unmount();
  }
  expect(p.choose.mock.calls).toEqual([[group], [group]]);
  expect(p.refresh).not.toHaveBeenCalled();
});
test("keeps the selection offline and reports an expired session through the account", async () => {
  const p = setup();
  vi.mocked(p.account.openRecipientConversation).mockResolvedValue({
    kind: "unauthorized",
  });
  const view = render(<StartConversationDialog {...p} />);
  fireEvent.click(
    await screen.findByRole("checkbox", { name: /^person-1(?: |$)/ }),
  );
  view.rerender(<StartConversationDialog {...p} online={false} />);
  expect(submit().getAttribute("aria-disabled")).toBe("true");
  expect(screen.getByText("1 selected · direct message")).toBeTruthy();
  view.rerender(<StartConversationDialog {...p} />);
  await screen.findByRole("checkbox", { name: /^person-1(?: |$)/ });
  expect(tick("person-1").checked).toBe(true);
  fireEvent.click(submit());
  await waitFor(() =>
    expect(p.sessionIssue).toHaveBeenCalledExactlyOnceWith("unauthorized"),
  );
});

test("selects a local result before remote eligibility and sorts by login on subsequent pages", async () => {
  const p = setup();
  const later = deferred<{ profiles: typeof peers; nextPage: null }>();
  vi.mocked(p.account.readConversationRecipients).mockImplementation(
    async (_team, q, _signal, partial) => {
      if (q.kind === "page" && q.page === 0)
        return { profiles: [peers[0]], nextPage: 1 };
      partial?.({ profiles: [peers[2]], nextPage: null });
      return later.promise;
    },
  );
  render(<StartConversationDialog {...p} />);
  const more = await screen.findByRole("button", { name: "Show more" });
  fireEvent.click(more);
  const local = await screen.findByRole<HTMLInputElement>("checkbox", {
    name: "person-3",
  });
  fireEvent.click(local);
  local.focus();
  expect(
    screen.getByText("Checking people from other installations…"),
  ).toBeTruthy();
  expect(local.checked).toBe(true);
  expect(screen.queryByRole("checkbox", { name: "person-2" })).toBeNull();
  await act(async () =>
    later.resolve({ profiles: [peers[2], peers[1]], nextPage: null }),
  );
  expect(
    screen
      .getAllByRole("checkbox")
      .map((row) => row.getAttribute("aria-label")),
  ).toEqual(["person-1", "person-2", "person-3"]);
  expect(tick("person-3")).toBe(local);
  expect(local.checked).toBe(true);
  expect(document.activeElement).toBe(local);
  expect(screen.getByText("1 person added")).toBeTruthy();
});

test("keeps paging filtered pages, and restarts at page zero after access is refused", async () => {
  const p = setup();
  const reads = vi.mocked(p.account.readConversationRecipients);
  reads
    .mockResolvedValueOnce({ profiles: [], nextPage: 1 })
    .mockRejectedValueOnce(
      new ResponseError(new Response(null, { status: 403 })),
    )
    .mockResolvedValueOnce({ profiles: [peers[0]], nextPage: null });
  const view = render(<StartConversationDialog {...p} />);
  const more = await screen.findByRole("button", { name: "Show more" });
  expect(screen.queryByText("No people found")).toBeNull();
  fireEvent.click(more);
  await screen.findByText("You don’t have access to this list");
  expect(screen.getByRole("searchbox").getAttribute("aria-disabled")).toBe(
    "true",
  );
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  view.unmount();
  render(<StartConversationDialog {...p} />);
  await screen.findByRole("checkbox", { name: "person-1" });
  expect(reads.mock.calls.map(([, q]) => q)).toEqual([
    { kind: "page", page: 0 },
    { kind: "page", page: 1 },
    { kind: "page", page: 0 },
  ]);
});

test("ignores a superseded search's partial and final recipients", async () => {
  const p = setup();
  const late = deferred<{ profiles: typeof peers; nextPage: null }>();
  let update: Parameters<Account["readConversationRecipients"]>[3];
  let old: AbortSignal | undefined;
  const reads = vi.mocked(p.account.readConversationRecipients);
  reads.mockImplementation(async (_team, q, signal, progress) => {
    if (q.kind === "page") return { profiles: [own], nextPage: null };
    if (q.term === "first") {
      update = progress;
      old = signal;
      progress?.({ profiles: [peers[0]], nextPage: null });
      return late.promise;
    }
    return { profiles: [peers[1]], nextPage: null };
  });
  const view = render(<StartConversationDialog {...p} />);
  const search = screen.getByRole("searchbox");
  fireEvent.input(search, { target: { value: "first" } });
  await screen.findByRole("checkbox", { name: "person-1" });
  fireEvent.input(search, { target: { value: "second" } });
  await screen.findByRole("checkbox", { name: "person-2" });
  expect(old?.aborted).toBe(true);
  await act(async () => {
    update?.({ profiles: [peers[2]], nextPage: null });
    late.resolve({ profiles: [peers[3]], nextPage: null });
  });
  expect(
    screen
      .getAllByRole("checkbox")
      .map((row) => row.getAttribute("aria-label")),
  ).toEqual(["person-2"]);
  view.unmount();
  expect(reads.mock.calls.at(-1)?.[2]?.aborted).toBe(true);
});

function recentSetup() {
  const props = setup();
  const former = { ...person(30), deleteAt: 1 };
  const active = peers[0];
  const direct = (p: typeof active, n: number) => ({
    ...room(p.id, "D", own.id + "__" + p.id),
    lastPostAt: n,
  });
  const group = {
    ...room("g".repeat(26), "G", "private-group"),
    displayName: "person-1, person-2",
    lastPostAt: 22,
  };
  const history = direct(former, 30);
  const profiles = [
    active,
    former,
    ...Array.from({ length: 21 }, (_, i) => person(i + 40)),
  ];
  const channels = [
    direct(active, 21),
    group,
    history,
    direct(peers[1], 0),
    ...profiles.slice(2).map((p, i) => direct(p, 20 - i)),
  ];
  const visible = {
    profiles: Object.fromEntries(profiles.map((p) => [p.id, p])),
    usernames: {},
  };
  return {
    props: {
      ...props,
      visible,
      directory: {
        ...props.directory,
        value: { selectedChannel: null, data: { categories: [], channels } },
      },
    },
    history,
    group,
  };
}
test("recent chats use last post time and allow opening deactivated history without creating a conversation", async () => {
  const { props, history } = recentSetup();
  render(<StartConversationDialog {...props} />);
  const first = await screen.findByRole("button", {
    name: /person-30.*Deactivated/,
  });
  await screen.findByRole("checkbox", { name: "Select person-1" });
  const buttons = screen.getAllByRole("button").filter((b) => b.closest("li"));
  expect(buttons).toHaveLength(20);
  expect(buttons.slice(0, 3).map((b) => b.textContent)).toEqual([
    expect.stringContaining("person-30"),
    expect.stringContaining("Group message"),
    expect.stringContaining("person-1"),
  ]);
  expect(screen.queryByRole("checkbox", { name: /person-30/ })).toBeNull();
  expect(screen.getAllByRole("checkbox", { name: /person-1$/ })).toHaveLength(
    1,
  );
  expect(tick("person-2")).toBeTruthy();
  fireEvent.keyDown(screen.getByRole("searchbox"), { key: "ArrowDown" });
  expect(document.activeElement).toBe(first);
  fireEvent.click(first);
  expect(props.choose).toHaveBeenCalledWith(history);
  expect(props.account.openRecipientConversation).not.toHaveBeenCalled();
});
test("selection prevents opening history, clearing it allows opening a matching group", async () => {
  const { props, group } = recentSetup();
  render(<StartConversationDialog {...props} />);
  const check = await screen.findByRole("checkbox", {
    name: "Select person-1",
  });
  fireEvent.keyDown(check, { key: "Enter" });
  expect((check as HTMLInputElement).checked).toBe(true);
  fireEvent.click(
    screen.getAllByRole("button", { name: /Clear selection/ })[0],
  );
  expect(props.choose).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: /person-1\s*@person-1/ }));
  expect((check as HTMLInputElement).checked).toBe(false);
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "@person-2" },
  });
  fireEvent.click(await screen.findByRole("button", { name: /Group message/ }));
  expect(props.choose).toHaveBeenCalledWith(group);
  expect(props.account.openRecipientConversation).not.toHaveBeenCalled();
});

test("leaves composing arrow keys in the search field even with recent results", async () => {
  const { props } = recentSetup();
  render(<StartConversationDialog {...props} />);
  await screen.findByRole("checkbox", { name: "Select person-1" });
  const field = screen.getByRole("searchbox");
  field.focus();
  for (const event of [{ isComposing: true }, { keyCode: 229 }]) {
    expect(fireEvent.keyDown(field, { key: "ArrowDown", ...event })).toBe(true);
    expect(document.activeElement).toBe(field);
  }
  fireEvent.compositionStart(field);
  expect(fireEvent.keyDown(field, { key: "ArrowDown" })).toBe(true);
  fireEvent.compositionEnd(field);
  fireEvent.keyDown(field, { key: "ArrowDown" });
  expect(document.activeElement).not.toBe(field);
});

test("deselecting a pinned recipient keeps focus on its checkbox under Recent", async () => {
  const { props } = recentSetup();
  render(<StartConversationDialog {...props} />);
  fireEvent.click(
    await screen.findByRole("checkbox", { name: "Select person-1" }),
  );
  const field = screen.getByRole("searchbox");
  fireEvent.change(field, { target: { value: "person-2" } });
  await screen.findByRole("checkbox", { name: "person-2" });
  fireEvent.change(field, { target: { value: "" } });
  await screen.findByRole("checkbox", { name: "person-2" });
  const pinned = tick("person-1");
  pinned.focus();
  fireEvent.keyDown(pinned, { key: "Enter" });
  const recent = screen.getByRole<HTMLInputElement>("checkbox", {
    name: "Select person-1",
  });
  expect(recent.checked).toBe(false);
  expect(document.activeElement).toBe(recent);
  fireEvent.keyDown(recent, { key: "ArrowDown" });
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: /person-1\s*@person-1/ }),
  );
});

test("quick switch describes unread deactivated history with both labels", async () => {
  const { props, history } = recentSetup();
  history.totalMsgCount = history.totalMsgCountRoot = 1;
  const source = {
    ...props,
    connection: { readSavedProfiles: async () => props.visible },
    serverUrl: "https://chat.example.test",
    teamName: "demo",
    snapshot: props.directory.value,
    preferences: workspacePreferences(own.id, [], {}, {}),
    recent: new Set([history.id]),
    unavailable: "No channel list",
  };
  render(<QuickSwitch source={source} />);
  fireEvent.click(screen.getByRole("button", { name: "Find a channel" }));
  const row = await screen.findByRole("option", {
    name: "person-30",
    description: /Deactivated.*Unread messages/,
  });
  expect(row.textContent).toContain("Deactivated");
  expect(row.textContent).toContain("Unread messages");
});

function QuickSwitch({
  source,
}: {
  source: Parameters<typeof useWorkspaceQuickSwitch>[0];
}) {
  const finder = useWorkspaceQuickSwitch(source, vi.fn(), vi.fn());
  return (
    <>
      {finder.trigger}
      {finder.dialog}
    </>
  );
}

test("loads an uncached deactivated DM peer for history without granting recipient eligibility", async () => {
  const { props, history } = recentSetup();
  const peer = { ...person(30), deleteAt: 42 };
  const saved = { profiles: {}, usernames: {} };
  const refreshSavedProfiles = vi.fn().mockResolvedValue([peer]);
  const account = {
    ...props.account,
    readSavedProfiles: vi.fn().mockResolvedValue(saved),
    refreshSavedProfiles,
  };
  const directory = {
    ...props.directory,
    value: {
      selectedChannel: null,
      data: { channels: [history], categories: [] },
    },
  };
  render(
    <StartConversationDialog
      {...props}
      account={account}
      visible={saved}
      directory={directory}
    />,
  );
  const historyButton = await screen.findByRole("button", {
    name: /person-30.*Deactivated/,
  });
  expect(refreshSavedProfiles).toHaveBeenCalledExactlyOnceWith(
    { ids: [peer.id], usernames: [] },
    expect.any(AbortSignal),
  );
  expect(screen.queryByRole("checkbox", { name: /person-30/ })).toBeNull();
  fireEvent.click(historyButton);
  expect(props.choose).toHaveBeenCalledWith(history);
  expect(account.openRecipientConversation).not.toHaveBeenCalled();
});

test.each([false, true])(
  "a late peer deactivation leaves only history, already selected %s",
  async (selected) => {
    const { props, history } = recentSetup();
    const pending = deferred<ReturnType<typeof person>[]>();
    const peer = { ...person(30), updateAt: 10 };
    const account = {
      ...props.account,
      readSavedProfiles: vi
        .fn()
        .mockResolvedValue({ profiles: {}, usernames: {} }),
      refreshSavedProfiles: vi.fn().mockReturnValue(pending.promise),
    };
    vi.mocked(account.readConversationRecipients).mockResolvedValue({
      profiles: [peer, peers[0]],
      nextPage: null,
    });
    const directory = {
      ...props.directory,
      value: {
        selectedChannel: null,
        data: { channels: [history], categories: [] },
      },
    };
    render(
      <StartConversationDialog
        {...props}
        visible={undefined}
        account={account}
        directory={directory}
      />,
    );
    const checkbox = await screen.findByRole("checkbox", { name: /person-30/ });
    checkbox.focus();
    if (selected) fireEvent.click(checkbox);
    expect(submit().getAttribute("aria-disabled")).toBe(String(!selected));
    await act(async () => pending.resolve([{ ...peer, deleteAt: 42 }]));
    expect(screen.queryByRole("checkbox", { name: /person-30/ })).toBeNull();
    const button = screen.getByRole("button", {
      name: /person-30.*Deactivated/,
    });
    expect(submit().getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(submit());
    expect(account.openRecipientConversation).not.toHaveBeenCalled();
    expect(props.choose).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByRole("searchbox"));
    expect(tick("person-1")).toBeTruthy();
    fireEvent.click(button);
    expect(props.choose).toHaveBeenCalledWith(history);
  },
);

test("a reactivated recipient with a newer update is selectable despite old deactivated history", async () => {
  const { props } = recentSetup();
  vi.mocked(props.account.readConversationRecipients).mockResolvedValue({
    profiles: [{ ...person(30), updateAt: 45 }],
    nextPage: null,
  });
  render(<StartConversationDialog {...props} />);
  const checkbox = await screen.findByRole("checkbox", { name: /person-30/ });
  fireEvent.click(checkbox);
  expect(submit().getAttribute("aria-disabled")).toBe("false");
  expect(
    screen.queryByRole("button", { name: /person-30.*Deactivated/ }),
  ).toBeNull();
});

test("live workspace deactivation overrides an older saved peer while the picker stays open", async () => {
  const { props } = recentSetup();
  const active = { ...peers[0], updateAt: 10 };
  const saved = { profiles: { [active.id]: active }, usernames: {} };
  const account = {
    ...props.account,
    readSavedProfiles: vi.fn().mockResolvedValue(saved),
  };
  const view = render(
    <StartConversationDialog {...props} visible={saved} account={account} />,
  );
  fireEvent.click(
    await screen.findByRole("checkbox", { name: "Select person-1" }),
  );
  const visible = {
    profiles: { [active.id]: { ...active, deleteAt: 44 } },
    usernames: {},
  };
  view.rerender(
    <StartConversationDialog {...props} visible={visible} account={account} />,
  );
  expect(screen.queryByRole("checkbox", { name: /person-1$/ })).toBeNull();
  expect(submit().getAttribute("aria-disabled")).toBe("true");
  expect(
    screen.getByRole("button", { name: /person-1.*Deactivated/ }),
  ).toBeTruthy();
});

test.each([true, false])(
  "directory deactivation clears selection only on explicit evidence, returned %s",
  async (explicit) => {
    const props = setup();
    const row = (i: number, delete_at = 0) => ({
      id: person(i).id,
      username: "person-" + i,
      delete_at,
    });
    const fetchApi = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json([row(1), row(2)]))
      .mockResolvedValueOnce(
        Response.json(explicit ? [row(1, 34), row(2)] : [row(2)]),
      );
    const config = new Configuration({
      basePath: "https://example.test",
      fetchApi,
    });
    props.account.readConversationRecipients = (team, query, signal, early) =>
      readConversationRecipients(
        config,
        own.id,
        team,
        query,
        async () => ({ dmRecipientScope: "team" }),
        signal,
        early,
      );
    render(<StartConversationDialog {...props} />);
    fireEvent.click(await screen.findByRole("checkbox", { name: "person-1" }));
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "person" },
    });
    await screen.findByRole("checkbox", { name: "person-2" });
    expect(screen.queryByRole("checkbox", { name: "person-1" })).toBeNull();
    expect(submit().getAttribute("aria-disabled")).toBe(String(explicit));
  },
);

test("a partial workspace profile cannot reactivate a saved deactivated peer", async () => {
  const { props } = recentSetup();
  const peer = peers[0];
  const account = {
    ...props.account,
    readSavedProfiles: vi.fn().mockResolvedValue({
      profiles: { [peer.id]: { ...peer, deleteAt: 42 } },
      usernames: {},
    }),
  };
  const visible = {
    profiles: { [peer.id]: { ...peer, deleteAt: null, updateAt: 55 } },
    usernames: {},
  };
  render(
    <StartConversationDialog {...props} account={account} visible={visible} />,
  );
  await screen.findByRole("checkbox", { name: "person-2" });
  expect(screen.queryByRole("checkbox", { name: /person-1$/ })).toBeNull();
  expect(
    screen.getByRole("button", { name: /person-1.*Deactivated/ }),
  ).toBeTruthy();
});

test("a confirmed reactivation survives a search that omits the peer without making them eligible", async () => {
  const { props } = recentSetup();
  const active = { ...person(30), updateAt: 50 };
  vi.mocked(props.account.readConversationRecipients)
    .mockResolvedValueOnce({ profiles: [active], nextPage: null })
    .mockResolvedValue({ profiles: [peers[0]], nextPage: null });
  render(<StartConversationDialog {...props} />);
  await screen.findByRole("checkbox", { name: /person-30/ });
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "person-30" },
  });
  await screen.findByRole("checkbox", { name: /person-1$/ });
  expect(screen.queryByRole("checkbox", { name: /person-30/ })).toBeNull();
  expect(
    screen.getByRole("button", { name: /person-30/ }).textContent,
  ).not.toContain("Deactivated");
});
test("group expansion drops a newly deactivated selection but preserves the roster", async () => {
  const props = groupSetup();
  const view = render(<StartConversationDialog {...props} />);
  fireEvent.click(await screen.findByRole("checkbox", { name: "person-3" }));
  const visible = {
    profiles: Object.fromEntries(
      [peers[0], peers[2]].map((p) => [p.id, { ...p, deleteAt: 38 }]),
    ),
    usernames: {},
  };
  view.rerender(<StartConversationDialog {...props} visible={visible} />);
  expect(screen.queryByRole("checkbox", { name: "person-3" })).toBeNull();
  expect(tick("person-1").checked).toBe(true);
  expect(screen.getByText("Same people · this conversation")).toBeTruthy();
});

test("remote reactivation changes history without granting DM eligibility", async () => {
  const { props } = recentSetup();
  const fetchApi = vi.fn<typeof fetch>().mockResolvedValue(
    Response.json([
      {
        id: person(30).id,
        username: "person-30",
        delete_at: 0,
        update_at: 50,
        remote_id: "r".repeat(26),
      },
      { id: peers[0].id, username: peers[0].username, delete_at: 0 },
    ]),
  );
  const config = new Configuration({
    basePath: "https://example.test",
    fetchApi,
  });
  props.account.readConversationRecipients = (team, query, signal, early) =>
    readConversationRecipients(
      config,
      own.id,
      team,
      query,
      async () => ({ dmRecipientScope: "team", sharedChannelDMs: false }),
      signal,
      early,
    );
  render(<StartConversationDialog {...props} />);
  await screen.findByRole("checkbox", { name: /person-1$/ });
  expect(screen.queryByRole("checkbox", { name: /person-30/ })).toBeNull();
  expect(
    screen.getByRole("button", { name: /person-30/ }).textContent,
  ).not.toContain("Deactivated");
});

test("Quick Switch indexes a renamed partial profile while retaining confirmed activity", async () => {
  const { props, history } = recentSetup();
  const renamed = {
    ...person(30),
    username: "current-login",
    deleteAt: null,
    updateAt: 50,
  };
  const saved = { ...person(30), deleteAt: 42, updateAt: 42 };
  const source = {
    ...props,
    visible: { profiles: { [renamed.id]: renamed }, usernames: {} },
    connection: {
      readSavedProfiles: async () => ({
        profiles: { [saved.id]: saved },
        usernames: {},
      }),
    },
    serverUrl: "https://chat.example.test",
    teamName: "demo",
    snapshot: props.directory.value,
    preferences: workspacePreferences(own.id, [], {}, {}),
    recent: new Set([history.id]),
    unavailable: "No channel list",
  };
  render(<QuickSwitch source={source} />);
  fireEvent.click(screen.getByRole("button", { name: "Find a channel" }));
  await act(async () => {});
  fireEvent.change(screen.getByRole("combobox"), {
    target: { value: "current-login" },
  });
  expect(
    screen.getByRole("option", {
      name: "current-login",
      description: /Deactivated/,
    }),
  ).toBeTruthy();
});
