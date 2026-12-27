import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { ResponseError } from "../../vendor/mattermost/index.js";
import { channelProfile } from "../mattermost/channel-profiles.ts";
import { ChannelMembersPanel } from "./ChannelMembersPanel.tsx";
import { HideGuestTags } from "./display-preferences.ts";
import "./workspace-dom.test-utils.ts";

type Props = ComponentProps<typeof ChannelMembersPanel>;
const member = (username: string, guest = false) => ({
  profile: channelProfile({
    id: username.padEnd(26, "c"),
    username,
    firstName: username,
    lastName: "Example",
    ...(guest && { roles: "system_guest" }),
  }),
  schemeGuest: guest,
  schemeAdmin: false,
  roles: "channel_user",
});
const ada = member("ada"),
  lin = member("lin", true);
type Page = Awaited<ReturnType<Props["account"]["readChannelMemberDirectory"]>>;
function setup() {
  const read = vi.fn<Props["account"]["readChannelMemberDirectory"]>();
  const props: Props = {
    account: { readChannelMemberDirectory: read },
    channelId: "c".repeat(26),
    name: "Releases",
    nameFormat: "full_name",
    language: "en",
    online: true,
    back: vi.fn(),
    close: vi.fn(),
    sessionIssue: vi.fn(),
  };
  return { props, read };
}
function management() {
  const members =
    vi.fn<NonNullable<Props["management"]>["account"]["changeChannelMember"]>();
  const check =
    vi.fn<
      NonNullable<Props["management"]>["account"]["readChannelMemberState"]
    >();
  const candidates =
    vi.fn<
      NonNullable<Props["management"]>["account"]["readChannelMemberCandidates"]
    >();
  return {
    api: {
      account: {
        changeChannelMember: members,
        readChannelMemberState: check,
        readChannelMemberCandidates: candidates,
      },
      teamId: "t".repeat(26),
      viewer: "v".repeat(26),
      members: true,
      roles: true,
      report: vi.fn(),
      membershipChanged: vi.fn(),
    },
    members,
    check,
    candidates,
  };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
test("paginates at the visible boundary, deduplicates in server order and retries the same page", async () => {
  const observed = vi.fn<(target: Element, enter: () => void) => void>();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(
        private readonly onIntersection: (
          entries: { isIntersecting: boolean; intersectionRatio: number }[],
        ) => void,
      ) {}
      observe(target: Element) {
        observed(target, () =>
          this.onIntersection([{ isIntersecting: true, intersectionRatio: 1 }]),
        );
      }
      disconnect() {}
    },
  );
  const { props, read } = setup();
  read
    .mockResolvedValueOnce({ members: [ada], nextPage: 1 })
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ members: [ada, lin], nextPage: null });
  render(<ChannelMembersPanel {...props} />);
  const more = await screen.findByRole("button", { name: "Show more members" });
  const enter = await waitFor(() => {
    expect(observed).toHaveBeenCalledExactlyOnceWith(
      more,
      expect.any(Function),
    );
    return observed.mock.calls[0][1];
  });
  more.focus();
  act(enter);
  const retry = await screen.findByRole("button", { name: "Try again" });
  expect(document.activeElement).toBe(retry);
  fireEvent.click(retry);
  expect((await screen.findByText("Guest")).closest("li")).toBe(
    document.activeElement,
  );
  expect(
    screen
      .getAllByRole("listitem")
      .map((r) => r.querySelector("strong")?.textContent),
  ).toEqual(["ada Example", "lin Example"]);
  expect(read.mock.calls.map((call) => call[1])).toEqual([
    { kind: "page", page: 0 },
    { kind: "page", page: 1 },
    { kind: "page", page: 1 },
  ]);
});

test("uses channel membership when a guest promotion races the profile read", async () => {
  const { props, read } = setup();
  read.mockResolvedValue({
    members: [
      { ...lin, schemeGuest: false },
      { ...ada, schemeGuest: true },
    ],
    nextPage: null,
  });
  render(<ChannelMembersPanel {...props} />);
  const guest = await screen.findByText("Guest");
  expect(guest.closest("li")).toBe(screen.getByText("@ada").closest("li"));
  expect(screen.getByText("@lin")).toBeTruthy();
});

test("hiding guest labels leaves the channel role and handle visible", async () => {
  const { props, read } = setup();
  read.mockResolvedValue({
    members: [{ ...ada, schemeAdmin: true }, lin],
    nextPage: null,
  });
  render(
    <HideGuestTags value={true}>
      <ChannelMembersPanel {...props} />
    </HideGuestTags>,
  );
  await screen.findByText("@lin");
  expect(screen.queryByText("Guest")).toBeNull();
  expect(screen.getByText("Admin")).toBeTruthy();
});

test("keeps focus in the list when the last page contains only existing members", async () => {
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  const { props, read } = setup();
  read
    .mockResolvedValueOnce({ members: [ada, lin], nextPage: 1 })
    .mockResolvedValueOnce({ members: [lin], nextPage: null });
  render(<ChannelMembersPanel {...props} />);
  const more = await screen.findByRole("button", { name: "Show more members" });
  more.focus();
  await act(async () => fireEvent.click(more));
  expect(
    screen.queryByRole("button", { name: "Show more members" }),
  ).toBeNull();
  expect(document.activeElement).toBe(screen.getAllByRole("listitem").at(-1));
});
test("typing during a slow member search keeps one delay and leaves the field focused", async () => {
  vi.useFakeTimers();
  const { props, read } = setup();
  let resolve!: (p: Page) => void;
  read
    .mockResolvedValueOnce({ members: [ada], nextPage: null })
    .mockReturnValueOnce(new Promise<never>(() => {}))
    .mockReturnValueOnce(
      new Promise<Page>((done) => {
        resolve = done;
      }),
    );
  render(<ChannelMembersPanel {...props} />);
  await act(async () => {});
  const field = screen.getByRole("searchbox");
  field.focus();
  fireEvent.change(field, { target: { value: "li" } });
  await act(() => vi.advanceTimersByTimeAsync(600));
  fireEvent.change(field, { target: { value: "lin" } });
  await act(() => vi.advanceTimersByTimeAsync(399));
  expect(screen.queryByText("Loading members…")).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(screen.getByText("Loading members…")).toBeTruthy();
  await act(async () => resolve({ members: [lin], nextPage: null }));
  expect(screen.getByText("@lin")).toBeTruthy();
  expect(screen.queryByText("Loading members…")).toBeNull();
  expect(document.activeElement).toBe(field);
  expect(read).toHaveBeenCalledTimes(3);
});

async function compactMemberRetry() {
  const name = "Couldn’t update the member list";
  fireEvent.click(await screen.findByRole("button", { name }));
  return within(screen.getByRole("dialog", { name })).getByRole("button", {
    name: "Try again",
  });
}

test("a failed roster refresh keeps the header retry accessible throughout another read", async () => {
  const { props, read } = setup();
  const refresh: NonNullable<Props["refreshMembers"]> = { current: null };
  let finish!: (page: Page) => void;
  read
    .mockResolvedValueOnce({ members: [ada], nextPage: null })
    .mockRejectedValueOnce(Error("offline"))
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
  render(<ChannelMembersPanel {...props} refreshMembers={refresh} />);
  const row = await screen.findByText("@ada");
  const header = screen
    .getByRole("heading", { name: "Members" })
    .closest("header");
  Object.defineProperty(header, "offsetWidth", { value: 680 });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await act(async () => {
    refresh.current?.(props.channelId);
  });
  const subtitle = screen.getByText("Releases");
  const retry = screen.getByRole("button", { name: "Try again" });
  fireEvent.click(retry);
  act(() => vi.advanceTimersByTime(6000));
  expect(retry.getAttribute("aria-disabled")).toBe("true");
  expect(document.activeElement).toBe(retry);
  expect(screen.queryByText("Updating the list…")).toBeNull();
  expect(screen.getByText("@ada")).toBe(row);
  expect(screen.getByText("Releases")).toBe(subtitle);
  await act(async () => finish({ members: [ada], nextPage: null }));
  expect(retry.isConnected).toBe(false);
  expect(screen.getByText("Releases")).toBeTruthy();
  expect(read).toHaveBeenCalledTimes(3);
});

test("a new search cancels in-flight reads; an old response cannot replace the current query", async () => {
  vi.useFakeTimers();
  const { props, read } = setup();
  let resolvePage: ((p: Page) => void) | undefined;
  read
    .mockResolvedValueOnce({ members: [ada], nextPage: null })
    .mockImplementationOnce(
      () =>
        new Promise<Page>((resolve) => {
          resolvePage = resolve;
        }),
    )
    .mockResolvedValueOnce({ members: [lin], nextPage: null })
    .mockResolvedValueOnce({ members: [], nextPage: null });
  render(<ChannelMembersPanel {...props} />);
  await act(async () => {});
  const input = screen.getByRole("searchbox");
  fireEvent.change(input, { target: { value: "li" } });
  await act(() => vi.advanceTimersByTimeAsync(100));
  fireEvent.change(input, { target: { value: " lin " } });
  expect(read.mock.calls[1][2]?.aborted).toBe(true);
  await act(() => vi.advanceTimersByTimeAsync(99));
  expect(read).toHaveBeenCalledTimes(2);
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(read.mock.calls[2][1]).toEqual({ kind: "search", term: "lin" });
  await act(async () => {
    resolvePage?.({ members: [ada], nextPage: null });
  });
  expect(screen.queryByText("@ada")).toBeNull();
  expect(screen.getByText("@lin")).toBeTruthy();
  await act(async () => fireEvent.change(input, { target: { value: "" } }));
  expect(screen.getByText("No members")).toBeTruthy();
});
test("an access denial drops previously visible rows; offline and session expiry do not expose the list", async () => {
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  const { props, read } = setup();
  read
    .mockResolvedValueOnce({ members: [ada], nextPage: 1 })
    .mockRejectedValueOnce(
      new ResponseError(new Response(null, { status: 403 })),
    )
    .mockRejectedValueOnce(
      new ResponseError(new Response(null, { status: 401 })),
    );
  const view = render(<ChannelMembersPanel {...props} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Show more members" }),
  );
  expect(
    await screen.findByRole("heading", {
      name: "No access to channel members",
    }),
  ).toBeTruthy();
  expect(screen.queryByText("@ada")).toBeNull();
  view.rerender(<ChannelMembersPanel {...props} online={false} />);
  expect(screen.getByRole("heading", { name: "No connection" })).toBeTruthy();
  expect(read).toHaveBeenCalledTimes(2);
  view.rerender(<ChannelMembersPanel {...props} />);
  await screen.findByRole("heading", { name: "No access to channel members" });
  expect(props.sessionIssue).toHaveBeenCalledWith("unauthorized");
});

test.each([true, false])(
  "keeps filter changes independent of a queued boundary callback (callback first: %s)",
  async (callbackFirst) => {
    let queued!: () => void;
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(
          private readonly intersect: (
            entries: { isIntersecting: boolean; intersectionRatio: number }[],
          ) => void,
        ) {}
        observe() {
          queued = () =>
            this.intersect([{ isIntersecting: true, intersectionRatio: 1 }]);
        }
        disconnect() {}
      },
    );
    const { props, read } = setup();
    let settleOld!: (page: Page) => void;
    const oldPage = new Promise<Page>((resolve) => {
      settleOld = resolve;
    });
    read.mockImplementation(async (_channel, query) => {
      if (query.kind === "search") return { members: [], nextPage: null };
      return query.page === 0 ? { members: [ada], nextPage: 1 } : oldPage;
    });
    render(<ChannelMembersPanel {...props} />);
    await screen.findByRole("button", { name: "Show more members" });
    const oldBoundary = queued;
    if (callbackFirst) act(oldBoundary);
    const search = screen.getByRole("searchbox");
    fireEvent.change(search, { target: { value: "nobody" } });
    if (!callbackFirst) act(oldBoundary);
    await screen.findByRole("heading", { name: "No members match “nobody”" });
    const oldRequest = read.mock.calls.find(
      ([, q]) => q.kind === "page" && q.page === 1,
    );
    expect(oldRequest?.[2]?.aborted ?? false).toBe(callbackFirst);

    fireEvent.change(search, { target: { value: "" } });
    await screen.findByText("@ada");
    act(oldBoundary);
    await act(async () => settleOld({ members: [lin], nextPage: null }));
    expect(screen.queryByText("@lin")).toBeNull();
    expect(read.mock.calls.map(([, q]) => q)).toEqual([
      { kind: "page", page: 0 },
      ...(callbackFirst ? [{ kind: "page", page: 1 }] : []),
      { kind: "search", term: "nobody" },
      { kind: "page", page: 0 },
    ]);
  },
);

test("shows role and removal based on their independent channel grants", async () => {
  const { props, read } = setup();
  const { api, members } = management();
  read
    .mockResolvedValueOnce({ members: [ada, lin], nextPage: null })
    .mockResolvedValueOnce({
      members: [{ ...ada, schemeAdmin: true }, lin],
      nextPage: null,
    });
  members.mockResolvedValue({ kind: "applied" });
  render(
    <ChannelMembersPanel {...props} management={{ ...api, members: false }} />,
  );
  await screen.findByText("ada Example");
  fireEvent.click(screen.getByRole("button", { name: "Manage" }));
  expect(screen.queryByRole("button", { name: "Add members" })).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Actions for lin Example" }),
  ).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: "Actions for ada Example" }),
  );
  expect(
    screen.queryByRole("button", { name: "Remove from channel" }),
  ).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Make channel admin" }));
  const admin = await screen.findByText("Admin");
  expect(
    admin.closest(".member-identity__name")?.querySelector("strong")
      ?.textContent,
  ).toBe("ada Example");
  expect(members).toHaveBeenCalledExactlyOnceWith(
    { channelId: props.channelId, userId: ada.profile.id },
    { kind: "role", admin: true },
    expect.any(AbortSignal),
  );
});

test("a failed partial-add refresh keeps the picker destination and retry focus", async () => {
  const { props, read } = setup();
  const { api, members, candidates } = management();
  const page = {
    profiles: [lin.profile, member("eve").profile],
    nextPage: null,
  };
  let finish!: (value: typeof page) => void;
  read.mockResolvedValue({ members: [ada], nextPage: null });
  candidates
    .mockResolvedValueOnce(page)
    .mockRejectedValueOnce(Error("offline"))
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
  members
    .mockResolvedValueOnce({ kind: "applied" })
    .mockResolvedValueOnce({ kind: "unconfirmed" });
  render(<ChannelMembersPanel {...props} management={api} />);
  fireEvent.click(await screen.findByRole("button", { name: "Add members" }));
  const picker = await screen.findByRole("dialog", { name: "Add members" });
  const subtitle = within(picker).getByText("Releases");
  fireEvent.click(
    await within(picker).findByRole("checkbox", { name: /lin Example/ }),
  );
  fireEvent.click(
    await within(picker).findByRole("checkbox", { name: /eve Example/ }),
  );
  const add = picker.querySelector<HTMLButtonElement>("footer button");
  if (!add) throw Error("Missing add action");
  Object.defineProperty(picker.querySelector("header"), "offsetWidth", {
    value: 680,
  });
  fireEvent.click(add);
  const retry = await within(picker).findByRole("button", {
    name: "Refresh list",
  });
  expect(subtitle.isConnected).toBe(true);
  fireEvent.click(retry);
  expect(document.activeElement).toBe(retry);
  expect(retry.getAttribute("aria-disabled")).toBe("true");
  expect(within(picker).getByText("Releases")).toBe(subtitle);
  await act(async () => finish(page));
  expect(retry.isConnected).toBe(false);
  expect(
    within(picker).getByRole<HTMLInputElement>("checkbox", {
      name: /eve Example/,
    }).checked,
  ).toBe(true);
  expect(candidates).toHaveBeenCalledTimes(3);
});

test("keeps the failed candidates selected after a partial add", async () => {
  const { props, read } = setup();
  const { api, members, check, candidates } = management();
  const other = member("eve").profile;
  read.mockResolvedValue({ members: [ada], nextPage: null });
  candidates.mockResolvedValue({
    profiles: [lin.profile, other],
    nextPage: null,
  });
  members
    .mockResolvedValueOnce({ kind: "applied" })
    .mockResolvedValueOnce({ kind: "unconfirmed" });
  check.mockResolvedValue({ kind: "absent" });
  render(<ChannelMembersPanel {...props} management={api} />);
  fireEvent.click(await screen.findByRole("button", { name: "Add members" }));
  fireEvent.click(await screen.findByRole("checkbox", { name: /lin Example/ }));
  fireEvent.click(await screen.findByRole("checkbox", { name: /eve Example/ }));
  const picker = await screen.findByRole("dialog", { name: "Add members" });
  const button = () => picker.querySelector<HTMLButtonElement>("footer button");
  const add = button();
  if (!add) throw Error("Missing add action");
  fireEvent.click(add);
  await screen.findByText(/Added 1 of 2/);
  expect(screen.queryByRole("checkbox", { name: /lin Example/ })).toBeNull();
  expect(
    screen.getByRole<HTMLInputElement>("checkbox", { name: /eve Example/ })
      .checked,
  ).toBe(true);
  fireEvent.click(await screen.findByRole("button", { name: "Check" }));
  await screen.findByText("The change wasn’t applied.");
  expect(members).toHaveBeenCalledTimes(2);
  expect(check).toHaveBeenCalledExactlyOnceWith(
    { channelId: props.channelId, userId: other.id },
    expect.any(AbortSignal),
  );
});

test("keeps keyboard focus on a demoted member after the roster reorders", async () => {
  const { props, read } = setup();
  const { api, members } = management();
  const cat = { ...member("cat"), schemeAdmin: true };
  read
    .mockResolvedValueOnce({
      members: [{ ...ada, schemeAdmin: true }, cat, lin],
      nextPage: null,
    })
    .mockResolvedValueOnce({ members: [cat, ada, lin], nextPage: null });
  members.mockResolvedValue({ kind: "applied" });
  render(<ChannelMembersPanel {...props} management={api} />);
  await screen.findByText("ada Example");
  fireEvent.click(screen.getByRole("button", { name: "Manage" }));
  const action = screen.getByRole("button", {
    name: "Actions for ada Example",
  });
  action.focus();
  fireEvent.click(action);
  fireEvent.click(
    screen.getByRole("button", { name: "Remove channel admin role" }),
  );
  await waitFor(() =>
    expect(screen.getAllByRole("listitem")[0].textContent).toContain(
      "cat Example",
    ),
  );
  expect(document.activeElement).toBe(action);
});

test.each(["applied", "unconfirmed", "retry"] as const)(
  "follows a demoted member onto the next signed roster page (%s)",
  async (kind) => {
    const { props, read } = setup();
    const { api, members } = management();
    const admins = Array.from({ length: 100 }, (_, index) => ({
      ...member(`admin${index}`),
      schemeAdmin: true,
    }));
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    read.mockResolvedValueOnce({
      members: [{ ...ada, schemeAdmin: true }, ...admins.slice(0, 99)],
      nextPage: 1,
    });
    if (kind === "retry") read.mockRejectedValueOnce(new Error("offline"));
    read
      .mockResolvedValueOnce({ members: admins, nextPage: 1 })
      .mockResolvedValueOnce({ members: [ada], nextPage: null });
    members.mockResolvedValue({ kind: kind === "retry" ? "applied" : kind });
    render(<ChannelMembersPanel {...props} management={api} />);
    await screen.findByText("ada Example");
    fireEvent.click(screen.getByRole("button", { name: "Manage" }));
    const action = screen.getByRole("button", {
      name: "Actions for ada Example",
    });
    action.focus();
    fireEvent.click(action);
    fireEvent.click(
      screen.getByRole("button", { name: "Remove channel admin role" }),
    );
    if (kind === "unconfirmed") {
      await screen.findByText(/The result is unconfirmed/);
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    }
    if (kind === "retry") fireEvent.click(await compactMemberRetry());
    await waitFor(() => {
      const last = screen.getAllByRole("listitem").at(-1);
      if (!last) throw Error("Missing last channel member");
      expect(last?.textContent).toContain("ada Example");
      expect(within(last).queryByText("Admin")).toBeNull();
    });
    expect(document.activeElement).toBe(action);
    expect(members).toHaveBeenCalledTimes(1);
    expect(read.mock.calls.map(([, query]) => query)).toEqual([
      { kind: "page", page: 0 },
      { kind: "page", page: 0 },
      ...(kind === "retry" ? [{ kind: "page", page: 0 }] : []),
      { kind: "page", page: 1 },
    ]);
  },
);

test("returns from the header retry to the edited member within a roster search", async () => {
  const { props, read } = setup();
  const { api, members } = management();
  const admins = [{ ...ada, schemeAdmin: true }, lin];
  read
    .mockResolvedValueOnce({ members: admins, nextPage: null })
    .mockResolvedValueOnce({ members: admins, nextPage: null })
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ members: [lin, ada], nextPage: null });
  members.mockResolvedValue({ kind: "applied" });
  render(<ChannelMembersPanel {...props} management={api} />);
  await screen.findByText("@ada");
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "example" },
  });
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  fireEvent.click(screen.getByRole("button", { name: "Manage" }));
  const action = screen.getByRole("button", {
    name: "Actions for ada Example",
  });
  action.focus();
  fireEvent.click(action);
  fireEvent.click(
    screen.getByRole("button", { name: "Remove channel admin role" }),
  );
  fireEvent.click(await compactMemberRetry());
  await waitFor(() => {
    expect(screen.queryByText("Admin")).toBeNull();
    expect(document.activeElement).toBe(action);
  });
  expect(read.mock.calls.map(([, query]) => query)).toEqual([
    { kind: "page", page: 0 },
    { kind: "search", term: "example" },
    { kind: "search", term: "example" },
    { kind: "search", term: "example" },
  ]);
  expect(members).toHaveBeenCalledTimes(1);
});

test("keeps the scrolled position when a focused member is above the next-page boundary", async () => {
  const { props, read } = setup();
  const { api } = management();
  const eve = member("eve");
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  read
    .mockResolvedValueOnce({ members: [ada, lin], nextPage: 1 })
    .mockResolvedValueOnce({ members: [eve], nextPage: null });
  render(<ChannelMembersPanel {...props} management={api} />);
  const more = await screen.findByRole("button", { name: "Show more members" });
  const pane = more.parentElement;
  if (!pane) throw Error("Missing scroll pane");
  fireEvent.click(screen.getByRole("button", { name: "Manage" }));
  const action = screen.getByRole("button", {
    name: "Actions for ada Example",
  });
  const [first, second] = screen.getAllByRole("listitem");
  vi.spyOn(pane, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 100, 400, 100),
  );
  vi.spyOn(first, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 400, 44),
  );
  vi.spyOn(second, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 120, 400, 44),
  );
  vi.spyOn(action, "getBoundingClientRect").mockReturnValue(
    new DOMRect(330, 0, 44, 44),
  );
  action.focus();
  pane.scrollTop = 720;
  fireEvent.click(more);
  await screen.findByText("@eve");
  expect(pane.scrollTop).toBe(720);
  expect(document.activeElement).toBe(action);
});

test("the member picker delays its first status but shows an early result immediately", async () => {
  const { props, read } = setup();
  const { api, candidates } = management();
  read.mockResolvedValue({ members: [ada], nextPage: null });
  let finish!: () => void;
  candidates.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = () => resolve({ profiles: [lin.profile], nextPage: null });
      }),
  );
  render(<ChannelMembersPanel {...props} management={api} />);
  const add = await screen.findByRole("button", { name: "Add members" });
  vi.useFakeTimers();
  fireEvent.click(add);
  const picker = within(screen.getByRole("dialog", { name: "Add members" }));
  act(() => vi.advanceTimersByTime(500));
  expect(picker.queryByText("Loading people…")).toBeNull();
  await act(async () => finish());
  expect(picker.getByRole("checkbox")).toBeTruthy();
  act(() => vi.advanceTimersByTime(1000));
  expect(picker.queryByText("Loading people…")).toBeNull();
  expect(candidates).toHaveBeenCalledOnce();
});

test("announces a pending candidate page and offers a retry after the read failed", async () => {
  const { props, read } = setup();
  const { api, candidates } = management();
  read.mockResolvedValue({ members: [ada], nextPage: null });
  let rejectNext: ((reason: Error) => void) | undefined;
  candidates
    .mockResolvedValueOnce({ profiles: [lin.profile], nextPage: 1 })
    .mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectNext = reject;
        }),
    );
  render(<ChannelMembersPanel {...props} management={api} />);
  fireEvent.click(await screen.findByRole("button", { name: "Add members" }));
  const search = within(
    await screen.findByRole("dialog", { name: "Add members" }),
  );
  const more = await search.findByRole("button", { name: "Show more people" });
  expect(more.classList.contains("channel-list-more")).toBe(true);
  more.focus();
  fireEvent.click(more);
  const pending = await search.findByRole("button", { name: "Loading more…" });
  expect(pending.getAttribute("aria-disabled")).toBe("true");
  expect(search.queryByRole("button", { name: "Show more people" })).toBeNull();
  await act(async () => rejectNext?.(new Error("offline")));
  const retry = await search.findByRole("button", { name: "Try again" });
  expect(retry.classList.contains("panel-state__action")).toBe(true);
  expect(document.activeElement).toBe(retry);
  expect(fireEvent.keyDown(retry, { key: "Enter", repeat: true })).toBe(false);
  expect(candidates).toHaveBeenCalledTimes(2);
  expect(search.queryByRole("button", { name: "Show more people" })).toBeNull();
});

test("rereads the first candidate page after a confirmed partial add", async () => {
  const { props, read } = setup();
  const { api, members, candidates } = management();
  const people = Array.from(
    { length: 101 },
    (_, index) => member(`candidate${index}`).profile,
  );
  read.mockResolvedValue({ members: [ada], nextPage: null });
  candidates.mockImplementation(async (_team, _channel, query) => {
    if (query.kind !== "page") throw Error("Unexpected candidate search");
    const start = query.page * 100;
    return {
      profiles: people.slice(start, start + 100),
      nextPage: people.length > start + 100 ? query.page + 1 : null,
    };
  });
  members
    .mockImplementationOnce(async () => {
      people.shift();
      return { kind: "applied" };
    })
    .mockResolvedValueOnce({
      kind: "refused",
      refusal: { status: 403, code: "fixture_refusal", message: "Forbidden" },
    });
  render(<ChannelMembersPanel {...props} management={api} />);
  fireEvent.click(await screen.findByRole("button", { name: "Add members" }));
  const picker = within(
    await screen.findByRole("dialog", { name: "Add members" }),
  );
  const destination = picker.getByText(props.name);
  fireEvent.click(
    await picker.findByRole("checkbox", { name: /candidate0 Example/ }),
  );
  const held = await picker.findByRole<HTMLInputElement>("checkbox", {
    name: /candidate1 Example/,
  });
  fireEvent.click(held);
  await picker.findByRole("button", { name: "Show more people" });
  fireEvent.click(picker.getByRole("button", { name: "Add" }));
  await picker.findByText(/Added 1 of 2/);
  expect(picker.getByText(props.name)).toBe(destination);
  await picker.findByRole("checkbox", { name: /candidate100 Example/ });
  expect(
    picker.queryByRole("checkbox", { name: /candidate0 Example/ }),
  ).toBeNull();
  expect(held.checked).toBe(true);
  expect(picker.queryByRole("button", { name: "Show more people" })).toBeNull();
  expect(candidates.mock.calls.map(([, , query]) => query)).toEqual([
    { kind: "page", page: 0, cursor: undefined },
    { kind: "page", page: 0, cursor: undefined },
  ]);
});

test("refreshes and focuses a surviving row after a confirmed departure during role assignment", async () => {
  const { props, read } = setup();
  const { api, members } = management();
  read
    .mockResolvedValueOnce({ members: [ada, lin], nextPage: null })
    .mockResolvedValueOnce({ members: [lin], nextPage: null });
  members.mockResolvedValue({ kind: "absent" });
  render(<ChannelMembersPanel {...props} management={api} />);
  await screen.findByText("@ada");
  fireEvent.click(screen.getByRole("button", { name: "Manage" }));
  fireEvent.click(
    screen.getByRole("button", { name: "Actions for ada Example" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Make channel admin" }));
  await waitFor(() =>
    expect(api.report).toHaveBeenCalledWith(
      "This person is no longer in the channel.",
      { tone: "info" },
    ),
  );
  await waitFor(() => expect(screen.queryByText("@ada")).toBeNull());
  expect(document.activeElement).toBe(screen.getByText("@lin").closest("li"));
  expect(members).toHaveBeenCalledTimes(1);
});

test.each(["role", "remove"] as const)(
  "locks only the confirmed member's controls while its roster refresh is pending (%s)",
  async (kind) => {
    const { props, read } = setup();
    const { api, members } = management();
    let finishRefresh: ((page: Page) => void) | undefined;
    read
      .mockResolvedValueOnce({ members: [ada, lin], nextPage: null })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishRefresh = resolve;
          }),
      );
    members.mockResolvedValue({ kind: "applied" });
    render(<ChannelMembersPanel {...props} management={api} />);
    await screen.findByText("@ada");
    fireEvent.click(screen.getByRole("button", { name: "Manage" }));
    const action = screen.getByRole("button", {
      name: "Actions for ada Example",
    });
    fireEvent.click(action);
    if (kind === "role") {
      fireEvent.click(
        screen.getByRole("button", { name: "Make channel admin" }),
      );
    } else {
      fireEvent.click(
        screen.getByRole("button", { name: "Remove from channel" }),
      );
      const confirmation = within(
        await screen.findByRole("dialog", { name: "Remove from channel?" }),
      );
      fireEvent.click(confirmation.getByRole("button", { name: "Remove" }));
    }
    await waitFor(() =>
      expect(api.report).toHaveBeenCalledWith("Channel members updated.", {
        tone: "success",
      }),
    );
    expect(action.getAttribute("aria-disabled")).toBe("true");
    expect(
      screen
        .getByRole("button", { name: "Actions for lin Example" })
        .hasAttribute("aria-disabled"),
    ).toBe(false);
    fireEvent.click(action);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(members).toHaveBeenCalledTimes(1);
    await act(async () =>
      finishRefresh?.({
        members: kind === "role" ? [{ ...ada, schemeAdmin: true }, lin] : [lin],
        nextPage: null,
      }),
    );
    if (kind === "role")
      expect(action.hasAttribute("aria-disabled")).toBe(false);
    else
      expect(
        screen.queryByRole("button", { name: "Actions for ada Example" }),
      ).toBeNull();
  },
);

test("reports successful additions when the roster filter keeps the added person out of view", async () => {
  const { props, read } = setup();
  const { api, members, candidates } = management();
  read.mockResolvedValue({ members: [ada], nextPage: null });
  candidates.mockResolvedValue({ profiles: [lin.profile], nextPage: null });
  members.mockResolvedValue({ kind: "applied" });
  render(<ChannelMembersPanel {...props} management={api} />);
  await screen.findByText("@ada");
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "ada" } });
  await waitFor(() =>
    expect(read).toHaveBeenCalledWith(
      props.channelId,
      { kind: "search", term: "ada" },
      expect.any(AbortSignal),
    ),
  );
  fireEvent.click(screen.getByRole("button", { name: "Add members" }));
  const picker = within(
    await screen.findByRole("dialog", { name: "Add members" }),
  );
  fireEvent.click(await picker.findByRole("checkbox", { name: /lin Example/ }));
  fireEvent.click(picker.getByRole("button", { name: "Add" }));
  await waitFor(() =>
    expect(screen.queryByRole("dialog", { name: "Add members" })).toBeNull(),
  );
  expect(screen.queryByText("@lin")).toBeNull();
  expect(api.report).toHaveBeenCalledWith("Added 1 of 1 members.", {
    tone: "success",
  });
});

test.each(["unconfirmed", "refused"] as const)(
  "returns keyboard focus to the role recovery action (%s)",
  async (kind) => {
    const { props, read } = setup();
    const { api, members, check } = management();
    read.mockResolvedValue({ members: [ada, lin], nextPage: null });
    let finishWrite: (() => void) | undefined;
    members.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishWrite = () =>
            resolve(
              kind === "unconfirmed"
                ? { kind }
                : {
                    kind,
                    refusal: {
                      status: 403,
                      code: "fixture_refusal",
                      message: "Forbidden",
                    },
                  },
            );
        }),
    );
    render(<ChannelMembersPanel {...props} management={api} />);
    await screen.findByText("@ada");
    fireEvent.click(screen.getByRole("button", { name: "Manage" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Actions for ada Example" }),
    );
    const command = screen.getByRole("button", { name: "Make channel admin" });
    command.focus();
    fireEvent.click(command);
    // Browsers move focus off the command while its fieldset is inert.
    command.blur();
    expect(document.activeElement).toBe(document.body);
    if (!finishWrite) throw Error("The write did not start.");
    await act(finishWrite);
    const recovery = screen.getByRole("button", {
      name: kind === "unconfirmed" ? "Check" : "Try again",
    });
    expect(document.activeElement).toBe(recovery);
    expect(fireEvent.keyDown(recovery, { key: "Enter", repeat: true })).toBe(
      false,
    );
    expect(members).toHaveBeenCalledTimes(1);
    expect(check).not.toHaveBeenCalled();
  },
);

test("retains a member's independent removal action after a role refusal", async () => {
  const { props, read } = setup();
  const { api, members } = management();
  read
    .mockResolvedValueOnce({ members: [ada, lin], nextPage: null })
    .mockResolvedValueOnce({ members: [lin], nextPage: null });
  members
    .mockResolvedValueOnce({
      kind: "refused",
      refusal: { status: 403, code: "fixture_refusal", message: "Forbidden" },
    })
    .mockResolvedValueOnce({ kind: "applied" });
  const view = render(<ChannelMembersPanel {...props} management={api} />);
  await screen.findByText("ada Example");
  fireEvent.click(screen.getByRole("button", { name: "Manage" }));
  fireEvent.click(
    screen.getByRole("button", { name: "Actions for ada Example" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Make channel admin" }));
  await screen.findByRole("button", { name: "Try again" });
  view.rerender(
    <ChannelMembersPanel {...props} management={{ ...api, roles: false }} />,
  );
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Remove from channel" }));
  const confirmation = await screen.findByRole("dialog", {
    name: "Remove from channel?",
  });
  expect(within(confirmation).queryByRole("status")).toBeNull();
  fireEvent.click(within(confirmation).getByRole("button", { name: "Remove" }));
  await waitFor(() => expect(screen.queryByText("ada Example")).toBeNull());
  expect(members.mock.calls.map(([, action]) => action)).toEqual([
    { kind: "role", admin: true },
    { kind: "remove" },
  ]);
});

test.each([
  [{ defaultChannel: true }, "lin", "build"],
  [{ groupConstrained: true }, "build", "lin"],
] as const)(
  "removes only the permitted guest or bot in a restricted roster (%j)",
  async (restriction, removable, protectedMember) => {
    const { props, read } = setup();
    const { api } = management();
    const bot = member("build");
    bot.profile.isBot = true;
    read.mockResolvedValue({ members: [ada, lin, bot], nextPage: null });
    render(
      <ChannelMembersPanel
        {...props}
        management={{ ...api, roles: false, ...restriction }}
      />,
    );
    await screen.findByText("ada Example");
    expect(screen.getByRole("button", { name: "Add members" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Manage" }));
    expect(
      screen.queryByRole("button", { name: "Actions for ada Example" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", {
        name: `Actions for ${protectedMember} Example`,
      }),
    ).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: `Actions for ${removable} Example` }),
    );
    expect(
      screen.getByRole("button", { name: "Remove from channel" }),
    ).toBeTruthy();
  },
);

test("offline removal leaves the confirmation intact until the user can decide", async () => {
  const { props, read } = setup();
  const { api, members } = management();
  read.mockResolvedValue({ members: [ada, lin], nextPage: null });
  const panel = (online: boolean) => (
    <ChannelMembersPanel {...props} management={api} online={online} />
  );
  const { rerender } = render(panel(true));
  await screen.findByText("ada Example");
  fireEvent.click(screen.getByRole("button", { name: "Manage" }));
  fireEvent.click(
    screen.getByRole("button", { name: "Actions for ada Example" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Remove from channel" }));
  const confirmation = within(
    screen.getByRole("dialog", { name: "Remove from channel?" }),
  );
  const remove = confirmation.getByRole("button", { name: "Remove" });
  rerender(panel(false));
  expect(remove.getAttribute("aria-disabled")).toBe("true");
  expect(fireEvent.keyDown(remove, { key: "Enter" })).toBe(false);
  fireEvent.click(remove);
  expect(confirmation.queryByRole("status")).toBeNull();

  rerender(panel(true));
  expect(confirmation.getByRole("button", { name: "Remove" })).toBe(remove);
  expect(remove.hasAttribute("aria-disabled")).toBe(false);
  fireEvent.click(confirmation.getByRole("button", { name: "Cancel" }));
  expect(members).not.toHaveBeenCalled();
});

test("closing an unconfirmed removal refreshes the signed roster without another write", async () => {
  const { props, read } = setup();
  const { api, members } = management();
  let finishRefresh: ((page: Page) => void) | undefined;
  read
    .mockResolvedValueOnce({ members: [ada, lin], nextPage: null })
    .mockImplementationOnce(
      () =>
        new Promise<Page>((resolve) => {
          finishRefresh = resolve;
        }),
    );
  members.mockResolvedValue({ kind: "unconfirmed" });
  render(<ChannelMembersPanel {...props} management={api} />);
  await screen.findByText("ada Example");
  fireEvent.click(screen.getByRole("button", { name: "Manage" }));
  const action = screen.getByRole("button", {
    name: "Actions for ada Example",
  });
  fireEvent.click(action);
  fireEvent.click(screen.getByRole("button", { name: "Remove from channel" }));
  const confirmation = within(
    screen.getByRole("dialog", { name: "Remove from channel?" }),
  );
  fireEvent.click(confirmation.getByRole("button", { name: "Remove" }));
  await confirmation.findByText(/The result is unconfirmed/);
  expect(
    fireEvent.keyDown(confirmation.getByRole("button", { name: "Check" }), {
      key: "Enter",
      repeat: true,
    }),
  ).toBe(false);
  fireEvent.click(confirmation.getByRole("button", { name: "Cancel" }));
  expect(document.activeElement).toBe(action);
  expect(fireEvent.keyDown(action, { key: "Enter", repeat: true })).toBe(false);
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  await act(async () => finishRefresh?.({ members: [lin], nextPage: null }));
  await waitFor(() => expect(screen.queryByText("ada Example")).toBeNull());
  expect(screen.getByText("lin Example")).toBeTruthy();
  expect(document.activeElement).toBe(screen.getByRole("listitem"));
  expect(read).toHaveBeenCalledTimes(2);
  expect(members).toHaveBeenCalledTimes(1);
});

test.each(["direct", "retry"] as const)(
  "focuses the last row of the previous page when a removal empties a deep window (%s)",
  async (path) => {
    const { props, read } = setup();
    const { api, members } = management();
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    const saved = new Map([
      [
        props.channelId,
        {
          query: "",
          pages: [{ page: 2, rows: [ada], next: null }],
          place: { ids: [ada.profile.id], index: 0, offset: 0, visible: 1 },
        },
      ],
    ]);
    let previousPage: ((page: Page) => void) | undefined;
    read.mockResolvedValueOnce({ members: [ada], nextPage: null });
    if (path === "retry") read.mockRejectedValueOnce(new Error("offline"));
    read
      .mockResolvedValueOnce({ members: [], nextPage: null })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            previousPage = resolve;
          }),
      );
    members.mockResolvedValue({ kind: "unconfirmed" });
    render(<ChannelMembersPanel {...props} history={saved} management={api} />);
    await screen.findByText("@ada");
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "Manage" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Actions for ada Example" }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Remove from channel" }),
    );
    const confirmation = within(
      await screen.findByRole("dialog", { name: "Remove from channel?" }),
    );
    fireEvent.click(confirmation.getByRole("button", { name: "Remove" }));
    await confirmation.findByText(/The result is unconfirmed/);
    fireEvent.click(confirmation.getByRole("button", { name: "Cancel" }));
    if (path === "retry") {
      const retry = await compactMemberRetry();
      fireEvent.click(retry);
      expect(document.activeElement).toBe(retry);
    } else {
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Actions for ada Example" }),
      );
    }
    await waitFor(() => expect(previousPage).toBeDefined());
    const eve = member("eve");
    await act(async () => previousPage?.({ members: [lin, eve], nextPage: 2 }));
    expect(document.activeElement).toBe(
      (await screen.findByText("@lin")).closest("li"),
    );
    expect(read.mock.calls.map(([, query]) => query)).toEqual([
      { kind: "page", page: 2 },
      { kind: "page", page: 2 },
      ...(path === "retry" ? [{ kind: "page", page: 2 }] : []),
      { kind: "page", page: 1 },
    ]);
    const earlier = screen.getByRole("button", { name: "Show more members" });
    expect(
      earlier.compareDocumentPosition(screen.getByText("@eve")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(members).toHaveBeenCalledTimes(1);
  },
);

test("keeps the adjacent loaded member focused after retrying a removal refresh", async () => {
  const { props, read } = setup();
  const { api, members } = management();
  const eve = member("eve");
  const saved = new Map([
    [
      props.channelId,
      {
        query: "",
        pages: [
          { page: 0, rows: [lin, eve], next: 1 },
          { page: 1, rows: [ada], next: null },
        ],
        place: {
          ids: [lin.profile.id, eve.profile.id, ada.profile.id],
          index: 2,
          offset: 0,
          visible: 1,
        },
      },
    ],
  ]);
  read
    .mockResolvedValueOnce({ members: [lin, eve], nextPage: 1 })
    .mockResolvedValueOnce({ members: [ada], nextPage: null })
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ members: [lin, eve], nextPage: 1 })
    .mockResolvedValueOnce({ members: [], nextPage: null });
  members.mockResolvedValue({ kind: "unconfirmed" });
  render(<ChannelMembersPanel {...props} history={saved} management={api} />);
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  fireEvent.click(screen.getByRole("button", { name: "Manage" }));
  fireEvent.click(
    screen.getByRole("button", { name: "Actions for ada Example" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Remove from channel" }));
  const confirmation = within(
    await screen.findByRole("dialog", { name: "Remove from channel?" }),
  );
  fireEvent.click(confirmation.getByRole("button", { name: "Remove" }));
  await confirmation.findByText(/The result is unconfirmed/);
  fireEvent.click(confirmation.getByRole("button", { name: "Cancel" }));
  fireEvent.click(await compactMemberRetry());
  await waitFor(() => expect(screen.queryByText("@ada")).toBeNull());
  expect(document.activeElement).toBe(screen.getByText("@eve").closest("li"));
  expect(members).toHaveBeenCalledTimes(1);
});

test("keeps a federated member visible without offering roster actions", async () => {
  const { props, read } = setup();
  const { api } = management();
  const remote = {
    ...member("remote"),
    profile: channelProfile({
      id: "f".repeat(26),
      username: "remote",
      firstName: "Remote",
    }),
    isRemote: true as const,
  };
  read.mockResolvedValue({ members: [remote, ada], nextPage: null });
  render(<ChannelMembersPanel {...props} management={api} />);
  await screen.findByText("@remote");
  fireEvent.click(screen.getByRole("button", { name: "Manage" }));
  expect(
    screen.queryByRole("button", { name: "Actions for Remote" }),
  ).toBeNull();
  expect(
    screen.getByRole("button", { name: "Actions for ada Example" }),
  ).toBeTruthy();
});

test("a held Enter cannot retry a refused add or reopen the picker", async () => {
  const { props, read } = setup();
  const { api, members, candidates } = management();
  read.mockResolvedValue({ members: [ada], nextPage: null });
  candidates.mockResolvedValue({ profiles: [lin.profile], nextPage: null });
  members.mockResolvedValue({
    kind: "refused",
    refusal: { status: 403, code: "fixture_refusal", message: "Forbidden" },
  });
  render(<ChannelMembersPanel {...props} management={api} />);
  const opener = await screen.findByRole("button", { name: "Add members" });
  fireEvent.click(opener);
  const picker = within(
    await screen.findByRole("dialog", { name: "Add members" }),
  );
  fireEvent.click(await picker.findByRole("checkbox", { name: /lin Example/ }));
  const add = picker.getByRole("button", { name: /^Add$/ });
  add.focus();
  fireEvent.click(add);
  const retry = await picker.findByRole("button", { name: "Try again" });
  expect(document.activeElement).toBe(retry);
  expect(fireEvent.keyDown(retry, { key: "Enter", repeat: true })).toBe(false);
  expect(members).toHaveBeenCalledOnce();
  fireEvent.click(picker.getByRole("button", { name: "Cancel" }));
  expect(document.activeElement).toBe(opener);
  expect(fireEvent.keyDown(opener, { key: "Enter", repeat: true })).toBe(false);
});

test("the picker distinguishes a missing grant from an offline candidate list", async () => {
  const { props, read } = setup();
  const { api, candidates, members } = management();
  read.mockResolvedValue({ members: [ada], nextPage: null });
  candidates.mockResolvedValue({ profiles: [lin.profile], nextPage: null });
  const panel = (online: boolean, allowed: boolean) => (
    <ChannelMembersPanel
      {...props}
      online={online}
      management={{ ...api, members: allowed }}
    />
  );
  const { rerender } = render(panel(true, true));
  fireEvent.click(await screen.findByRole("button", { name: "Add members" }));
  const picker = within(screen.getByRole("dialog", { name: "Add members" }));
  const field = picker.getByRole<HTMLInputElement>("searchbox");
  fireEvent.change(field, { target: { value: "lin" } });
  await waitFor(() => expect(candidates).toHaveBeenCalledTimes(2));
  const candidate = await picker.findByRole("checkbox", {
    name: /lin Example/,
  });
  candidate.focus();
  fireEvent.click(candidate);
  const heading = picker.getByRole("heading", { name: "Add members" });
  rerender(panel(false, true));
  expect(picker.getByRole("heading", { name: "No connection" })).toBeTruthy();
  expect(document.activeElement).toBe(heading);
  field.focus();
  rerender(panel(true, false));
  expect(picker.queryByText("No connection")).toBeNull();
  expect(
    picker.getByRole("heading", {
      name: "You don’t have permission to add members",
    }),
  ).toBeTruthy();
  expect(document.activeElement).toBe(heading);
  expect(field.disabled).toBe(true);
  expect(picker.queryByRole("checkbox")).toBeNull();
  expect(picker.getByText("Selected 1")).toBeTruthy();
  const add = picker.getByRole("button", { name: "Add" });
  expect(add.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(add);
  expect(candidates).toHaveBeenCalledTimes(2);

  rerender(panel(false, false));
  expect(picker.getByRole("heading", { name: "No connection" })).toBeTruthy();
  expect(picker.queryByRole("checkbox")).toBeNull();
  expect(add.getAttribute("aria-disabled")).toBe("true");
  rerender(panel(true, true));
  expect(field.disabled).toBe(false);
  expect(field.value).toBe("lin");
  expect(
    (
      await picker.findByRole<HTMLInputElement>("checkbox", {
        name: /lin Example/,
      })
    ).checked,
  ).toBe(true);
  expect(candidates).toHaveBeenCalledTimes(3);
  expect(document.activeElement).toBe(heading);
  fireEvent.click(picker.getByRole("button", { name: "Cancel" }));
  expect(members).not.toHaveBeenCalled();
});

test("checks an uncertain add after the write grant is revoked and leaves unsent candidates selected", async () => {
  const { props, read } = setup();
  const { api, candidates, check, members } = management();
  const eve = member("eve");
  read.mockResolvedValue({ members: [ada], nextPage: null });
  candidates.mockResolvedValue({
    profiles: [lin.profile, eve.profile],
    nextPage: null,
  });
  members.mockResolvedValueOnce({ kind: "unconfirmed" });
  check.mockResolvedValue({ kind: "member", admin: false });
  const view = render(<ChannelMembersPanel {...props} management={api} />);
  fireEvent.click(await screen.findByRole("button", { name: "Add members" }));
  fireEvent.click(await screen.findByRole("checkbox", { name: /lin Example/ }));
  fireEvent.click(await screen.findByRole("checkbox", { name: /eve Example/ }));
  fireEvent.click(screen.getByRole("button", { name: /^Add$/ }));
  const verify = await screen.findByRole("button", { name: "Check" });
  view.rerender(
    <ChannelMembersPanel {...props} management={{ ...api, members: false }} />,
  );
  const picker = within(screen.getByRole("dialog", { name: "Add members" }));
  expect(picker.queryByText("No connection")).toBeNull();
  expect(picker.getByText(/The result is unconfirmed/)).toBeTruthy();
  expect(check).not.toHaveBeenCalled();
  expect(verify.getAttribute("aria-disabled")).toBeNull();
  fireEvent.click(verify);
  expect(check).toHaveBeenCalledExactlyOnceWith(
    { channelId: props.channelId, userId: lin.profile.id },
    expect.any(AbortSignal),
  );
  const add = await screen.findByRole("button", { name: /^Add$/ });
  expect(add.getAttribute("aria-disabled")).toBe("true");
  expect(members).toHaveBeenCalledTimes(1);
  view.rerender(<ChannelMembersPanel {...props} management={api} />);
  await screen.findByText("Added 1 of 2 members.");
  expect(
    (
      await screen.findByRole<HTMLInputElement>("checkbox", {
        name: /eve Example/,
      })
    ).checked,
  ).toBe(true);
  expect(add.getAttribute("aria-disabled")).toBeNull();
});

test("sorts administrators first across loaded pages and in name search", async () => {
  const { props, read } = setup();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  const admin = { ...member("zoe"), schemeAdmin: true };
  const amy = member("amy");
  amy.profile.firstName = "Zelda";
  read
    .mockResolvedValueOnce({ members: [amy, lin], nextPage: 1 })
    .mockResolvedValueOnce({ members: [ada, admin], nextPage: null })
    .mockResolvedValueOnce({ members: [amy, ada, admin], nextPage: null });
  render(<ChannelMembersPanel {...props} />);
  const more = await screen.findByRole("button", { name: "Show more members" });
  more.focus();
  fireEvent.click(more);
  const order = () => screen.getAllByText(/^@/).map((row) => row.textContent);
  await waitFor(() =>
    expect(order()).toEqual(["@zoe", "@ada", "@lin", "@amy"]),
  );
  expect(document.activeElement).toBe(screen.getByText("@zoe").closest("li"));
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "example" },
  });
  await waitFor(() => expect(order()).toEqual(["@zoe", "@ada", "@amy"]));
});

test("a member query retires the previous list warning and its retry", async () => {
  const { props, read } = setup();
  const refresh: NonNullable<Props["refreshMembers"]> = { current: null };
  read
    .mockResolvedValueOnce({ members: [ada], nextPage: null })
    .mockRejectedValueOnce(Error("offline"))
    .mockResolvedValueOnce({ members: [lin], nextPage: null });
  render(<ChannelMembersPanel {...props} refreshMembers={refresh} />);
  await screen.findByText("@ada");
  await act(async () => {
    refresh.current?.(props.channelId);
  });
  const failure = { name: "Couldn’t update the member list" };
  fireEvent.click(screen.getByRole("button", failure));
  const dialog = screen.getByRole("dialog", failure);
  expect(
    within(dialog).getByText(/Members and roles may have changed/),
  ).toBeTruthy();
  const retry = within(dialog).getByRole("button", { name: "Try again" });
  const search = screen.getByRole("searchbox");
  fireEvent.change(search, { target: { value: "lin" } });
  expect(dialog.isConnected).toBe(false);
  fireEvent.click(retry);
  await screen.findByText("@lin");
  expect(read).toHaveBeenCalledTimes(3);
  expect(screen.queryByRole("button", failure)).toBeNull();
});

test("dismissing a failed empty roster check does not replay the empty result or steal focus", async () => {
  const { props, read } = setup();
  const refresh: NonNullable<Props["refreshMembers"]> = { current: null };
  let finish!: (value: Page) => void;
  read
    .mockResolvedValueOnce({ members: [], nextPage: null })
    .mockRejectedValueOnce(Error("offline"))
    .mockImplementationOnce(
      () =>
        new Promise<Page>((resolve) => {
          finish = resolve;
        }),
    );
  render(<ChannelMembersPanel {...props} refreshMembers={refresh} />);
  const empty = await screen.findByRole("heading", { name: "No members" });
  await act(async () => {
    refresh.current?.(props.channelId);
  });
  const failure = { name: "Couldn’t update the member list" };
  const status = screen.getByText(failure.name, {
    selector: '[role="status"]',
  });
  fireEvent.click(screen.getByRole("button", failure));
  const dialog = within(screen.getByRole("dialog", failure));
  expect(status.textContent).toBe("");
  expect(empty.isConnected).toBe(true);
  fireEvent.click(dialog.getByRole("button", { name: "Try again" }));
  fireEvent.click(dialog.getByRole("button", { name: "Close" }));
  expect(status.textContent).toBe("");
  const close = screen.getByRole("button", { name: "Close members" });
  close.focus();
  await act(async () => finish({ members: [ada], nextPage: null }));
  expect(document.activeElement).toBe(close);
  expect(screen.getByText("@ada")).toBeTruthy();
  expect(read).toHaveBeenCalledTimes(3);
});

test("a refusal while retrying a member refresh removes the obsolete warning and list", async () => {
  const { props, read } = setup();
  const refresh: NonNullable<Props["refreshMembers"]> = { current: null };
  read
    .mockResolvedValueOnce({ members: [ada], nextPage: null })
    .mockRejectedValueOnce(Error("offline"))
    .mockRejectedValueOnce(
      new ResponseError(new Response(null, { status: 403 })),
    );
  render(<ChannelMembersPanel {...props} refreshMembers={refresh} />);
  await screen.findByText("@ada");
  await act(async () => {
    refresh.current?.(props.channelId);
  });
  const retry = await compactMemberRetry();
  fireEvent.click(retry);
  const refusal = await screen.findByRole("heading", {
    name: "No access to channel members",
  });
  expect(screen.queryByText("@ada")).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  expect(document.activeElement === refusal).toBe(true);
  expect(read).toHaveBeenCalledTimes(3);
});

test("adding a member before the first roster page arrives still has a first-load retry", async () => {
  const { props, read } = setup();
  const { api, members, candidates } = management();
  read
    .mockReturnValueOnce(new Promise<never>(() => {}))
    .mockRejectedValueOnce(Error("offline"))
    .mockResolvedValueOnce({ members: [lin], nextPage: null });
  candidates.mockResolvedValue({ profiles: [lin.profile], nextPage: null });
  members.mockResolvedValue({ kind: "applied" });
  render(<ChannelMembersPanel {...props} management={api} />);
  await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole("button", { name: "Add members" }));
  const picker = within(
    await screen.findByRole("dialog", { name: "Add members" }),
  );
  fireEvent.click(await picker.findByRole("checkbox", { name: /lin Example/ }));
  fireEvent.click(picker.getByRole("button", { name: "Add" }));
  await screen.findByText("Couldn’t load the list");
  expect(
    screen.queryByRole("button", { name: "Couldn’t update the member list" }),
  ).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByText("@lin");
  expect(read).toHaveBeenCalledTimes(3);
  expect(members).toHaveBeenCalledTimes(1);
});

test.each(["pending", "failed"] as const)(
  "a second invitation replaces a %s roster read without dismissing the focused retry",
  async (phase) => {
    const { props, read } = setup();
    const refresh: NonNullable<Props["refreshMembers"]> = { current: null };
    let rejectFirst!: (cause: Error) => void;
    let fail!: (cause: Error) => void;
    read
      .mockResolvedValueOnce({ members: [ada], nextPage: null })
      .mockRejectedValueOnce(Error("offline"))
      .mockReturnValueOnce(
        new Promise<never>((_, reject) => {
          rejectFirst = reject;
        }),
      )
      .mockReturnValueOnce(
        new Promise<never>((_, reject) => {
          fail = reject;
        }),
      )
      .mockResolvedValueOnce({ members: [ada, lin], nextPage: null });
    render(<ChannelMembersPanel {...props} refreshMembers={refresh} />);
    await screen.findByText("@ada");
    const added = () => act(async () => refresh.current?.(props.channelId));
    await added();
    const retry = await compactMemberRetry();
    fireEvent.click(retry);
    const signal = read.mock.calls[2][2];
    if (phase === "failed") {
      await act(async () => rejectFirst(Error("offline")));
      expect(document.activeElement).toBe(retry);
      expect(retry.hasAttribute("aria-disabled")).toBe(false);
    }
    await added();
    expect(signal?.aborted).toBe(true);
    expect(document.activeElement).toBe(retry);
    expect(retry.getAttribute("aria-disabled")).toBe("true");
    await act(async () => fail(Error("offline")));
    expect(document.activeElement).toBe(retry);
    fireEvent.click(retry);
    await screen.findByText("@lin");
    expect(retry.isConnected).toBe(false);
    expect(read).toHaveBeenCalledTimes(5);
  },
);

test.each(["refused", "unconfirmed", "pending search"] as const)(
  "refreshing candidates after a partial add keeps the %s result separate",
  async (kind) => {
    const pending = kind === "pending search";
    const { props, read } = setup();
    const { api, candidates, members, check } = management();
    const eve = member("eve");
    read.mockResolvedValue({ members: [ada], nextPage: null });
    candidates.mockResolvedValueOnce({
      profiles: [lin.profile, eve.profile],
      nextPage: null,
    });
    if (pending) candidates.mockReturnValueOnce(new Promise<never>(() => {}));
    candidates
      .mockRejectedValueOnce(Error("offline"))
      .mockRejectedValueOnce(Error("still offline"))
      .mockResolvedValue({ profiles: [eve.profile], nextPage: null });
    members
      .mockResolvedValueOnce({ kind: "applied" })
      .mockResolvedValueOnce(
        kind !== "unconfirmed"
          ? {
              kind: "refused",
              refusal: {
                status: 403,
                code: "fixture_refusal",
                message: "Forbidden",
              },
            }
          : { kind },
      )
      .mockResolvedValue({ kind: "applied" });
    check.mockResolvedValue({ kind: "member", admin: false });
    render(<ChannelMembersPanel {...props} management={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "Add members" }));
    const picker = within(
      await screen.findByRole("dialog", { name: "Add members" }),
    );
    fireEvent.click(
      await picker.findByRole("checkbox", { name: /lin Example/ }),
    );
    const held = picker.getByRole<HTMLInputElement>("checkbox", {
      name: /eve Example/,
    });
    fireEvent.click(held);
    if (pending) {
      fireEvent.change(picker.getByRole("searchbox"), {
        target: { value: "eve" },
      });
      await waitFor(() => expect(candidates).toHaveBeenCalledTimes(2));
    }
    fireEvent.click(picker.getByRole("button", { name: "Add" }));

    const reason = { name: "Couldn’t update the candidate list" };
    const warning = await picker.findByRole("button", reason);
    const submit = { name: kind !== "unconfirmed" ? "Try again" : "Check" };
    const remaining = picker.getByRole("button", submit);
    fireEvent.click(warning);
    const dialog = within(screen.getByRole("dialog", reason));
    expect(dialog.getByText(/won’t add anyone/)).toBeTruthy();
    expect(candidates).toHaveBeenCalledTimes(pending ? 3 : 2);
    const refresh = { name: "Refresh list" };
    fireEvent.click(dialog.getByRole("button", refresh));
    fireEvent.click(await dialog.findByRole("button", refresh));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", reason)).toBeNull(),
    );
    expect(candidates).toHaveBeenCalledTimes(pending ? 5 : 4);
    expect(members).toHaveBeenCalledTimes(2);
    expect(check).not.toHaveBeenCalled();
    const selected = picker.getByRole<HTMLInputElement>("checkbox", {
      name: /eve Example/,
    });
    expect(selected.checked).toBe(true);
    if (!pending) expect(selected).toBe(held);
    expect(picker.queryByRole("checkbox", { name: /lin Example/ })).toBeNull();
    expect(picker.getByRole("button", submit)).toBe(remaining);
    expect(picker.getByText(/Added 1 of 2/)).toBeTruthy();
    fireEvent.click(remaining);
    await waitFor(() => expect(remaining.isConnected).toBe(false));
    expect(members).toHaveBeenCalledTimes(kind !== "unconfirmed" ? 3 : 2);
    expect(check).toHaveBeenCalledTimes(kind !== "unconfirmed" ? 0 : 1);
    expect(
      (kind !== "unconfirmed" ? members : check).mock.calls.at(-1)?.[0].userId,
    ).toBe(eve.profile.id);
  },
);
