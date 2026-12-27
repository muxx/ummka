import { readFileSync } from "node:fs";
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
import { isMobile } from "../build-platform.ts";
import { channelProfile } from "../mattermost/channel-profiles.ts";
import type { TeamMemberAction } from "../mattermost/team-membership-write.ts";
import { HideGuestTags } from "./display-preferences.ts";
import { TeamMembersDialog } from "./TeamMembersDialog.tsx";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import "./workspace-dom.test-utils.ts";

const teamId = "t".repeat(26);
const vera = channelProfile({
  id: "v".repeat(26),
  username: "vera",
  firstName: "Vera",
});
const lin = channelProfile({
  id: "l".repeat(26),
  username: "lin",
  firstName: "Lin",
  roles: "system_guest",
});

type TeamManagement = NonNullable<
  ComponentProps<typeof TeamMembersDialog>["management"]
>;

function show(
  compact = false,
  management?: TeamManagement,
  hideGuests = false,
) {
  const read = vi.fn<WorkspaceConnection["readTeamMemberDirectory"]>();
  const sessionIssue = vi.fn();
  render(<button type="button">Aurora team menu</button>);
  const opener = screen.getByRole<HTMLButtonElement>("button", {
    name: "Aurora team menu",
  });
  opener.focus();
  return {
    read,
    opener,
    sessionIssue,
    open() {
      const view = render(
        <HideGuestTags value={hideGuests}>
          <TeamMembersDialog
            account={{ readTeamMemberDirectory: read }}
            management={management}
            teamId={teamId}
            name="Aurora"
            nameFormat="full_name"
            language="en"
            compact={compact}
            online
            opener={opener}
            close={() => view.unmount()}
            chooseConversation={vi.fn()}
            sessionIssue={sessionIssue}
          />
        </HideGuestTags>,
      );
      return within(screen.getByRole("dialog", { name: "Team members" }));
    },
  };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("the team roster reports a slow first read without moving focus", () => {
  const { read, open } = show(true);
  read.mockReturnValue(new Promise<never>(() => {}));
  vi.useFakeTimers();
  try {
    const roster = open();
    const active = document.activeElement;
    act(() => vi.advanceTimersByTime(999));
    expect(roster.queryByText("Loading team members…")).toBeNull();
    act(() => vi.advanceTimersByTime(1));
    expect(roster.getByText("Loading team members…").getAttribute("role")).toBe(
      "status",
    );
    expect(document.activeElement).toBe(active);
    expect(read).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

test("respects the server guest label setting for confirmed team roles", async () => {
  const { read, open } = show(false, undefined, true);
  read.mockResolvedValue({
    members: [
      {
        profile: lin,
        role: { kind: "known", schemeAdmin: false, schemeGuest: true },
      },
    ],
    nextPage: null,
  });
  const roster = open();
  await roster.findByText("@lin");
  expect(roster.queryByText("Guest")).toBeNull();
});

test("lists the signed roster in server order and looks up a handle in the same team", async () => {
  const observe = vi.fn();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(private readonly callback: IntersectionObserverCallback) {}
      observe(target: Element) {
        observe(target);
        this.callback(
          [{ target, isIntersecting: true } as IntersectionObserverEntry],
          this as unknown as IntersectionObserver,
        );
      }
      disconnect() {}
    },
  );
  const { read, open, opener } = show();
  read
    .mockResolvedValueOnce({
      members: [
        {
          profile: vera,
          role: { kind: "known", schemeAdmin: true, schemeGuest: false },
        },
      ],
      nextPage: 1,
    })
    .mockResolvedValueOnce({
      members: [{ profile: lin, role: { kind: "hidden" } }],
      nextPage: null,
    })
    .mockResolvedValueOnce({
      members: [
        {
          profile: vera,
          role: { kind: "known", schemeAdmin: true, schemeGuest: false },
        },
      ],
      nextPage: null,
    });
  const dialog = open();
  const search = dialog.getByRole("searchbox", { name: "Find a team member" });
  const admin = await dialog.findByText("Admin");
  const name = admin.closest(".member-identity__name");
  expect(name?.querySelector("strong")?.textContent).toBe("Vera");
  const more = await dialog.findByRole("button", { name: "Show more" });
  expect(observe).not.toHaveBeenCalledWith(more);
  expect(read).toHaveBeenCalledOnce();
  fireEvent.click(more);
  await dialog.findByText("@lin");
  expect(
    dialog
      .getAllByRole("listitem")
      .map((row) => row.getAttribute("data-channel-list-row")),
  ).toEqual([vera.id, lin.id]);
  expect(dialog.queryByText("Guest")).toBeNull();
  fireEvent.change(search, { target: { value: "@vera" } });
  await dialog.findByText("@vera");
  expect(dialog.queryByText("@lin")).toBeNull();
  expect(read.mock.calls.map(([id, query]) => [id, query])).toEqual([
    [teamId, { kind: "page", page: 0 }],
    [teamId, { kind: "page", page: 1 }],
    [teamId, { kind: "search", term: "vera" }],
  ]);
  fireEvent.click(dialog.getByRole("button", { name: "Close" }));
  expect(document.activeElement).toBe(opener);
});

test("compact entry follows platform focus and a signed refusal leaves no profile rows", async () => {
  const { read, open } = show(true);
  read.mockRejectedValue(
    new ResponseError(new Response(null, { status: 403 })),
  );
  const dialog = open();
  expect(document.activeElement).toBe(
    isMobile
      ? dialog.getByRole("heading", { name: "Team members" })
      : dialog.getByRole("searchbox", { name: "Find a team member" }),
  );
  await dialog.findByRole("heading", {
    name: "You don’t have access to the team members",
  });
  expect(dialog.queryByRole("listitem")).toBeNull();
  expect(dialog.getByRole("searchbox").getAttribute("aria-disabled")).toBe(
    "true",
  );
  expect(read).toHaveBeenCalledOnce();
});

test.skipIf(isMobile)(
  "desktop narrowing keeps the open roster and its search focus",
  async () => {
    const read = vi
      .fn<WorkspaceConnection["readTeamMemberDirectory"]>()
      .mockResolvedValue({
        members: [{ profile: vera, role: { kind: "hidden" } }],
        nextPage: null,
      });
    const account = { readTeamMemberDirectory: read };
    const opener = document.createElement("button");
    const noop = () => {};
    const view = (compact: boolean) => (
      <TeamMembersDialog
        account={account}
        teamId={teamId}
        name="Aurora"
        nameFormat="full_name"
        language="en"
        compact={compact}
        online
        opener={opener}
        close={noop}
        chooseConversation={noop}
        sessionIssue={noop}
      />
    );
    const { rerender } = render(view(false));
    const dialog = screen.getByRole<HTMLDialogElement>("dialog", {
      name: "Team members",
    });
    const search = within(dialog).getByRole<HTMLInputElement>("searchbox");
    expect(document.activeElement).toBe(search);
    await within(dialog).findByText("@vera");
    fireEvent.change(search, { target: { value: "vera" } });
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    const reopen = vi.spyOn(dialog, "showModal");
    rerender(view(true));
    expect(reopen).not.toHaveBeenCalled();
    expect(dialog.open).toBe(true);
    expect(document.activeElement).toBe(search);
    expect(search.value).toBe("vera");
  },
);

const member = {
  kind: "known",
  schemeAdmin: false,
  schemeGuest: false,
} as const;

function management(
  grants: Partial<
    Pick<TeamManagement, "roles" | "removal" | "groupConstrained">
  > = {},
) {
  const change = vi
    .fn<WorkspaceConnection["changeTeamMember"]>()
    .mockResolvedValue({ kind: "applied" });
  const check = vi.fn<WorkspaceConnection["readTeamMemberState"]>();
  const viewer = "a".repeat(26);
  const checks = new Map<string, TeamMemberAction>();
  const api: TeamManagement = {
    account: { changeTeamMember: change, readTeamMemberState: check },
    viewer,
    roles: true,
    removal: true,
    checks,
    ...grants,
  };
  return { api, change, check, viewer };
}

function singleMemberDialog() {
  const account = {
    readTeamMemberDirectory: vi
      .fn<WorkspaceConnection["readTeamMemberDirectory"]>()
      .mockResolvedValue({
        members: [{ profile: vera, role: member }],
        nextPage: null,
      }),
  };
  const opener = document.createElement("button");
  const noop = () => {};
  return (grants: TeamManagement, online = true) => (
    <TeamMembersDialog
      account={account}
      management={grants}
      teamId={teamId}
      name="Aurora"
      nameFormat="full_name"
      language="en"
      compact={false}
      online={online}
      opener={opener}
      close={noop}
      chooseConversation={noop}
      sessionIssue={noop}
    />
  );
}

test("an offline check preserves an unconfirmed removal without another write", async () => {
  const { api, change, check } = management();
  change.mockResolvedValueOnce({ kind: "unconfirmed" });
  check.mockResolvedValueOnce({ kind: "member", admin: false, guest: false });
  const view = singleMemberDialog();
  const { rerender } = render(view(api));
  fireEvent.click(
    await screen.findByRole("button", { name: "Actions for Vera" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Remove from team" }));
  const removal = within(
    screen.getByRole("dialog", { name: "Remove from team?" }),
  );
  fireEvent.click(removal.getByRole("button", { name: "Remove" }));
  const verify = await removal.findByRole("button", { name: "Check" });
  const message = removal.getByRole("status").textContent;
  rerender(view(api, false));
  expect(verify.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(verify);
  expect(removal.getByRole("status").textContent).toBe(message);

  rerender(view(api));
  expect(check).not.toHaveBeenCalled();
  fireEvent.click(removal.getByRole("button", { name: "Check" }));
  await removal.findByText("The change wasn’t applied.");
  expect(check).toHaveBeenCalledOnce();
  expect(change).toHaveBeenCalledOnce();
});

test("keeps focus on the member when their management button becomes unavailable", async () => {
  const { api, change } = management();
  const view = singleMemberDialog();
  const { rerender } = render(view(api));
  const list = within(screen.getByRole("dialog", { name: "Team members" }));
  const actions = await list.findByRole("button", { name: "Actions for Vera" });
  actions.focus();
  rerender(view({ ...api, roles: false, removal: false }));
  expect(list.queryByRole("button", { name: "Actions for Vera" })).toBeNull();
  expect(document.activeElement).toBe(
    list.getByRole("button", { name: /@vera/ }),
  );
  expect(change).not.toHaveBeenCalled();
});

test("changes a team role through a row action and returns to the same filtered member", async () => {
  const { api, change } = management({ removal: false });
  const { read, open } = show(false, api);
  const ordinary = {
    members: [{ profile: vera, role: member }],
    nextPage: null,
  };
  read
    .mockResolvedValueOnce(ordinary)
    .mockResolvedValueOnce(ordinary)
    .mockResolvedValue({
      members: [{ profile: vera, role: { ...member, schemeAdmin: true } }],
      nextPage: null,
    });
  const list = open();
  await list.findByText("@vera");
  const search = list.getByRole<HTMLInputElement>("searchbox");
  fireEvent.change(search, { target: { value: "@vera" } });
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  const entry = list.getByRole("button", { name: "Actions for Vera" });
  fireEvent.click(entry);
  const actions = within(screen.getByRole("dialog", { name: "Vera" }));
  expect(
    actions.queryByRole("button", { name: "Remove from team" }),
  ).toBeNull();
  fireEvent.click(actions.getByRole("button", { name: "Make team admin" }));
  await list.findByText("Admin");
  expect(search.value).toBe("@vera");
  expect(document.activeElement).toBe(entry);
  expect(list.getByText("Team role updated.").getAttribute("role")).toBe(
    "status",
  );
  expect(change).toHaveBeenCalledExactlyOnceWith(
    { teamId, userId: vera.id },
    { kind: "role", admin: true },
    expect.any(AbortSignal),
  );
});

test("waits for the roster refresh before offering updated member actions", async () => {
  const { api, change } = management();
  const { read, open } = show(false, api);
  const tom = {
    profile: channelProfile({
      id: "m".repeat(26),
      username: "tom",
      firstName: "Tom",
    }),
    role: member,
  };
  type Roster = Awaited<ReturnType<typeof read>>;
  let finishRefresh!: (roster: Roster) => void;
  const refreshed = new Promise<Roster>((resolve) => {
    finishRefresh = resolve;
  });
  read
    .mockResolvedValueOnce({
      members: [{ profile: vera, role: member }, tom],
      nextPage: null,
    })
    .mockReturnValueOnce(refreshed);
  const list = open();
  fireEvent.click(
    await list.findByRole("button", { name: "Actions for Vera" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Make team admin" }));
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  const tomActions = list.getByRole("button", { name: "Actions for Tom" });
  expect(tomActions.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(tomActions);
  expect(screen.queryByRole("dialog", { name: "Tom" })).toBeNull();

  finishRefresh({
    members: [
      { profile: vera, role: { ...member, schemeAdmin: true } },
      { ...tom, systemAdmin: true },
    ],
    nextPage: null,
  });

  await waitFor(() =>
    expect(tomActions.getAttribute("aria-disabled")).not.toBe("true"),
  );
  fireEvent.click(tomActions);
  const actions = within(screen.getByRole("dialog", { name: "Tom" }));
  expect(actions.queryByRole("button", { name: "Make team admin" })).toBeNull();
  expect(
    actions.queryByRole("button", { name: "Remove from team" }),
  ).not.toBeNull();
  expect(change).toHaveBeenCalledExactlyOnceWith(
    { teamId, userId: vera.id },
    { kind: "role", admin: true },
    expect.any(AbortSignal),
  );
});

test("keeps removal independent of hidden roles and returns to the next roster row", async () => {
  const { api, change } = management({ roles: false });
  const { read, open } = show(false, api);
  const other = { profile: lin, role: { kind: "hidden" } as const };
  read
    .mockResolvedValueOnce({
      members: [{ profile: vera, role: { kind: "hidden" } }, other],
      nextPage: null,
    })
    .mockResolvedValue({ members: [other], nextPage: null });
  const list = open();
  const entry = await list.findByRole("button", { name: "Actions for Vera" });
  fireEvent.click(entry);
  const actions = within(screen.getByRole("dialog", { name: "Vera" }));
  expect(actions.queryByRole("button", { name: "Make team admin" })).toBeNull();
  fireEvent.click(actions.getByRole("button", { name: "Remove from team" }));
  const removal = within(
    screen.getByRole("dialog", { name: "Remove from team?" }),
  );
  expect(removal.getByText("Vera").parentElement?.textContent).toBe(
    "Vera · Aurora",
  );
  fireEvent.click(removal.getByRole("button", { name: "Cancel" }));
  expect(change).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(entry);
  fireEvent.click(entry);
  fireEvent.click(screen.getByRole("button", { name: "Remove from team" }));
  fireEvent.click(
    within(screen.getByRole("dialog", { name: "Remove from team?" })).getByRole(
      "button",
      { name: "Remove" },
    ),
  );
  await waitFor(() => expect(list.queryByText("@vera")).toBeNull());
  expect(document.activeElement).toBe(list.getByText("@lin").closest("li"));
  expect(
    list.getByText("Member removed from the team.").getAttribute("role"),
  ).toBe("status");
  expect(change).toHaveBeenCalledExactlyOnceWith(
    { teamId, userId: vera.id },
    { kind: "remove" },
    expect.any(AbortSignal),
  );
});

test.each([true, false])(
  "focuses the refreshed neighbor when removing the final row of a page (%s)",
  async (hasNext) => {
    const { api, change } = management({ roles: false });
    const { read, open } = show(false, api);
    const profiles = Array.from({ length: 101 }, (_, index) => ({
      profile: channelProfile({
        id: String(index + 1).padStart(26, "u"),
        username: `person${index + 1}`,
        firstName: `Person ${index + 1}`,
      }),
      role: { kind: "hidden" } as const,
    }));
    read
      .mockResolvedValueOnce({
        members: profiles.slice(0, 100),
        nextPage: hasNext ? 1 : null,
      })
      .mockResolvedValueOnce({
        members: [
          ...profiles.slice(0, 99),
          ...(hasNext ? [profiles[100]] : []),
        ],
        nextPage: null,
      });
    const list = open();
    const action = await list.findByRole("button", {
      name: "Actions for Person 100",
    });
    action.focus();
    fireEvent.click(action);
    fireEvent.click(screen.getByRole("button", { name: "Remove from team" }));
    const removal = within(
      screen.getByRole("dialog", { name: "Remove from team?" }),
    );
    fireEvent.click(removal.getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(list.queryByText("@person100")).toBeNull());
    const expected = list
      .getByText(hasNext ? "@person101" : "@person99")
      .closest("li");
    expect(document.activeElement).toBe(expected);
    expect(read.mock.calls.map(([, query]) => query)).toEqual([
      { kind: "page", page: 0 },
      { kind: "page", page: 0 },
    ]);
    expect(change).toHaveBeenCalledOnce();
  },
);

test.each([
  [{ kind: "absent" } as const, "Actions applied: 1."],
  [
    { kind: "member", admin: false, guest: false } as const,
    "Actions not applied: 1.",
  ],
])(
  "reports an unresolved removal after the member disappears and the roster reopens (%j)",
  async (observed, message) => {
    const { api, change, check } = management({ roles: false });
    const { read, open } = show(false, api);
    const other = { profile: lin, role: member };
    read
      .mockResolvedValueOnce({
        members: [{ profile: vera, role: member }, other],
        nextPage: null,
      })
      .mockResolvedValue({ members: [other], nextPage: null });
    change.mockResolvedValueOnce({ kind: "unconfirmed" });
    check
      .mockResolvedValueOnce({ kind: "hidden" })
      .mockResolvedValueOnce(observed);
    const list = open();
    fireEvent.click(
      await list.findByRole("button", { name: "Actions for Vera" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Remove from team" }));
    const removal = within(
      screen.getByRole("dialog", { name: "Remove from team?" }),
    );
    fireEvent.click(removal.getByRole("button", { name: "Remove" }));
    fireEvent.click(await removal.findByRole("button", { name: "Check" }));
    await list.findByRole("button", { name: "Check actions" });
    expect(list.queryByText("@vera")).toBeNull();
    fireEvent.click(list.getByRole("button", { name: "Close" }));
    const reopened = open();
    const pending = await reopened.findByRole("button", {
      name: "Check actions",
    });
    pending.focus();
    fireEvent.click(pending);
    await reopened.findByText(message);
    expect(
      reopened.queryByRole("button", { name: "Check actions" }),
    ).toBeNull();
    expect(document.activeElement).toBe(
      reopened.getByRole("heading", { name: "Team members" }),
    );
    expect(change).toHaveBeenCalledOnce();
    expect(check.mock.calls.map(([address]) => address)).toEqual([
      { teamId, userId: vera.id },
      { teamId, userId: vera.id },
    ]);
  },
);

test("keeps a missing removal check available after a failed page and refreshes after a hidden read", async () => {
  const { api, change, check } = management({ roles: false });
  const { read, open } = show(false, api);
  const target = { profile: vera, role: member };
  const other = { profile: lin, role: member };
  let endPage!: (error: ResponseError) => void;
  read
    .mockResolvedValueOnce({ members: [target, other], nextPage: 1 })
    .mockResolvedValueOnce({ members: [other], nextPage: 1 })
    .mockReturnValueOnce(
      new Promise((_, reject) => {
        endPage = reject;
      }),
    )
    .mockResolvedValueOnce({ members: [target, other], nextPage: null });
  change.mockResolvedValueOnce({ kind: "unconfirmed" });
  check.mockResolvedValue({ kind: "hidden" });
  const list = open();
  fireEvent.click(
    await list.findByRole("button", { name: "Actions for Vera" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Remove from team" }));
  const removal = within(
    screen.getByRole("dialog", { name: "Remove from team?" }),
  );
  fireEvent.click(removal.getByRole("button", { name: "Remove" }));
  fireEvent.click(await removal.findByRole("button", { name: "Check" }));
  const pending = await list.findByRole("button", { name: "Check actions" });
  fireEvent.click(list.getByRole("button", { name: "Show more" }));
  expect(list.getByRole("button", { name: "Check actions" })).toBe(pending);
  endPage(new ResponseError(new Response(null, { status: 503 })));
  await list.findByRole("button", { name: "Try again" });
  expect(list.getByRole("button", { name: "Check actions" })).toBe(pending);
  pending.focus();
  fireEvent.click(pending);
  await list.findByText("Unconfirmed: 1.");
  const action = await list.findByRole("button", { name: "Actions for Vera" });
  expect(list.queryByRole("button", { name: "Check actions" })).toBeNull();
  expect(document.activeElement).toBe(
    list.getByRole("heading", { name: "Team members" }),
  );
  fireEvent.click(action);
  expect(screen.getByRole("button", { name: "Check" })).toBeTruthy();
  expect(change).toHaveBeenCalledOnce();
  expect(check).toHaveBeenCalledTimes(2);
  expect(read.mock.calls.map(([, query]) => query)).toEqual([
    { kind: "page", page: 0 },
    { kind: "page", page: 0 },
    { kind: "page", page: 1 },
    { kind: "page", page: 0 },
  ]);
});

test("blocks changed role actions until a reappearing member is refreshed", async () => {
  const { api, change, check } = management();
  const { read, open } = show(false, api);
  api.checks.set(vera.id, { kind: "role", admin: true });
  const ordinary = {
    members: [{ profile: vera, role: member }],
    nextPage: null,
  };
  const withoutVera = {
    members: [{ profile: lin, role: member }],
    nextPage: null,
  };
  read
    .mockResolvedValueOnce(ordinary)
    .mockResolvedValueOnce(withoutVera)
    .mockResolvedValueOnce(ordinary)
    .mockRejectedValueOnce(
      new ResponseError(new Response(null, { status: 503 })),
    )
    .mockResolvedValue({
      members: [{ profile: vera, role: { ...member, schemeGuest: true } }],
      nextPage: null,
    });
  type State = Awaited<ReturnType<typeof check>>;
  let finishCheck!: (state: State) => void;
  check.mockReturnValueOnce(
    new Promise((resolve) => {
      finishCheck = resolve;
    }),
  );
  const list = open();
  await list.findByText("@vera");
  const search = list.getByRole("searchbox");
  fireEvent.change(search, { target: { value: "lin" } });
  const checkButton = await list.findByRole("button", {
    name: "Check actions",
  });
  checkButton.focus();
  fireEvent.click(checkButton);
  fireEvent.change(search, { target: { value: "" } });
  const actions = await list.findByRole("button", { name: "Actions for Vera" });
  expect(document.activeElement).toBe(
    list.getByRole("heading", { name: "Team members" }),
  );
  expect(actions.getAttribute("aria-disabled")).toBe("true");
  Object.defineProperty(
    search.closest("dialog")?.querySelector("header"),
    "offsetWidth",
    { value: 680 },
  );
  finishCheck({ kind: "member", admin: false, guest: true });
  const retry = await list.findByRole("button", { name: "Try again" });
  expect(actions.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(actions);
  expect(screen.queryByRole("dialog", { name: "Vera" })).toBeNull();
  fireEvent.click(retry);
  await list.findByText("Guest");
  await waitFor(() =>
    expect(actions.getAttribute("aria-disabled")).not.toBe("true"),
  );
  fireEvent.click(actions);
  expect(screen.queryByRole("button", { name: "Make team admin" })).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Remove from team" }),
  ).not.toBeNull();
  expect(change).not.toHaveBeenCalled();
  expect(check).toHaveBeenCalledOnce();
});

test("reports a departure when a role check finds that the person left the team", async () => {
  const { api, change, check } = management();
  const { read, open } = show(false, api);
  const other = { profile: lin, role: member };
  read
    .mockResolvedValueOnce({
      members: [{ profile: vera, role: member }, other],
      nextPage: null,
    })
    .mockResolvedValueOnce({ members: [other], nextPage: null });
  change.mockResolvedValueOnce({ kind: "unconfirmed" });
  check.mockResolvedValueOnce({ kind: "absent" });
  const list = open();
  fireEvent.click(
    await list.findByRole("button", { name: "Actions for Vera" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Make team admin" }));
  fireEvent.click(await screen.findByRole("button", { name: "Check" }));
  await list.findByText("This person is no longer in the team.");
  await waitFor(() => expect(list.queryByText("@vera")).toBeNull());
  expect(list.queryByText("Member removed from the team.")).toBeNull();
  expect(document.activeElement).toBe(list.getByText("@lin").closest("li"));
  expect(change).toHaveBeenCalledExactlyOnceWith(
    { teamId, userId: vera.id },
    { kind: "role", admin: true },
    expect.any(AbortSignal),
  );
  expect(check).toHaveBeenCalledExactlyOnceWith(
    { teamId, userId: vera.id },
    expect.any(AbortSignal),
  );
});

test("refreshes the roster when an exact role check identifies a guest", async () => {
  const { api, change, check } = management();
  const { read, open } = show(false, api);
  read
    .mockResolvedValueOnce({
      members: [{ profile: vera, role: member }],
      nextPage: null,
    })
    .mockResolvedValue({
      members: [{ profile: vera, role: { ...member, schemeGuest: true } }],
      nextPage: null,
    });
  change.mockResolvedValueOnce({ kind: "unconfirmed" });
  check.mockResolvedValueOnce({ kind: "member", admin: false, guest: true });
  const list = open();
  const entry = await list.findByRole("button", { name: "Actions for Vera" });
  fireEvent.click(entry);
  fireEvent.click(screen.getByRole("button", { name: "Make team admin" }));
  fireEvent.click(await screen.findByRole("button", { name: "Check" }));
  await list.findByText("Guest");
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  fireEvent.click(entry);
  expect(screen.queryByRole("button", { name: "Make team admin" })).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Remove from team" }),
  ).not.toBeNull();
  expect(change).toHaveBeenCalledOnce();
  expect(check).toHaveBeenCalledOnce();
});

test("retries a failed roster refresh and keeps a hidden removal read-only across reopen", async () => {
  const { api, change, check } = management({ roles: false });
  const { read, open } = show(false, api);
  const hidden = {
    members: [vera, lin].map((profile) => ({
      profile,
      role: { kind: "hidden" } as const,
    })),
    nextPage: null,
  };
  let recover!: (page: typeof hidden) => void;
  read
    .mockResolvedValueOnce(hidden)
    .mockRejectedValueOnce(
      new ResponseError(new Response(null, { status: 503 })),
    )
    .mockRejectedValueOnce(Error("still offline"))
    .mockImplementationOnce(
      () =>
        new Promise<typeof hidden>((resolve) => {
          recover = resolve;
        }),
    )
    .mockResolvedValue(hidden);
  change
    .mockResolvedValueOnce({ kind: "unconfirmed" })
    .mockResolvedValueOnce({ kind: "applied" });
  check
    .mockResolvedValueOnce({ kind: "hidden" })
    .mockResolvedValueOnce({ kind: "member", admin: false, guest: false });
  const list = open();
  const entry = await list.findByRole("button", { name: "Actions for Vera" });
  const other = list.getByRole("button", { name: "Actions for Lin" });
  render(
    <style>
      {readFileSync("src/channels/frame.css", "utf8")}
      {readFileSync("src/channels/channel-information.css", "utf8")}
    </style>,
  );
  expect(getComputedStyle(other).cursor).toBe("pointer");
  expect(other.getAttribute("aria-disabled")).not.toBe("true");
  fireEvent.click(other);
  const linActions = within(screen.getByRole("dialog", { name: "Lin" }));
  fireEvent.click(linActions.getByRole("button", { name: "Cancel" }));
  fireEvent.click(entry);
  fireEvent.click(screen.getByRole("button", { name: "Remove from team" }));
  const removal = within(
    screen.getByRole("dialog", { name: "Remove from team?" }),
  );
  fireEvent.click(removal.getByRole("button", { name: "Remove" }));
  fireEvent.click(await removal.findByRole("button", { name: "Check" }));
  const feedback = await list.findByText(
    "Mattermost did not confirm the result.",
  );
  expect(feedback.getAttribute("role")).toBe("status");
  expect(document.activeElement).toBe(entry);
  expect(read).toHaveBeenCalledTimes(2);
  expect(change).toHaveBeenCalledTimes(1);
  expect(check).toHaveBeenCalledExactlyOnceWith(
    { teamId, userId: vera.id },
    expect.any(AbortSignal),
  );
  const failure = { name: "Couldn’t update team members" };
  const warning = await list.findByRole("button", failure);
  expect(entry.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(entry);
  expect(
    screen.queryByRole("dialog", { name: "Remove from team?" }),
  ).toBeNull();
  expect(other.getAttribute("aria-disabled")).toBe("true");
  expect(getComputedStyle(other).cursor).toBe("default");
  other.focus();
  expect(document.activeElement).toBe(other);
  fireEvent.click(other);
  expect(screen.queryByRole("dialog", { name: "Lin" })).toBeNull();
  fireEvent.click(warning);
  const dialog = screen.getByRole("dialog", failure);
  expect(
    within(dialog).getByText(/Roles and membership may have changed/),
  ).toBeTruthy();
  expect(read).toHaveBeenCalledTimes(2);
  fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
  expect(document.activeElement).toBe(warning);
  fireEvent.click(warning);
  const details = screen.getByRole("dialog", failure);
  const retryRefresh = within(details).getByRole("button", {
    name: "Try again",
  });
  fireEvent.click(retryRefresh);
  await within(details).findByRole("button", { name: "Try again" });
  expect(document.activeElement).toBe(retryRefresh);
  expect(entry.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(retryRefresh);
  await waitFor(() => expect(read).toHaveBeenCalledTimes(4));
  expect(other.getAttribute("aria-disabled")).toBe("true");
  fireEvent.pointerDown(other);
  await act(async () => recover(hidden));
  expect(getComputedStyle(other).cursor).toBe("pointer");
  expect(other.getAttribute("aria-disabled")).not.toBe("true");
  await waitFor(() =>
    expect(entry.getAttribute("aria-disabled")).not.toBe("true"),
  );
  expect(read).toHaveBeenCalledTimes(4);
  expect(document.activeElement).toBe(entry);
  expect(details.isConnected).toBe(false);
  expect(check).toHaveBeenCalledTimes(1);
  expect(change).toHaveBeenCalledTimes(1);
  fireEvent.pointerUp(other);
  fireEvent.click(other, { detail: 1 });
  expect(screen.queryByRole("dialog", { name: "Lin" })).toBeNull();
  fireEvent.pointerDown(other);
  fireEvent.pointerUp(other);
  fireEvent.click(other, { detail: 1 });
  const freshActions = within(screen.getByRole("dialog", { name: "Lin" }));
  fireEvent.click(freshActions.getByRole("button", { name: "Cancel" }));
  fireEvent.click(entry);
  const resumed = within(
    screen.getByRole("dialog", { name: "Remove from team?" }),
  );
  expect(resumed.queryByRole("button", { name: "Remove" })).toBeNull();
  fireEvent.click(resumed.getByRole("button", { name: "Cancel" }));
  fireEvent.click(list.getByRole("button", { name: "Close" }));

  const reopened = open();
  fireEvent.click(
    await reopened.findByRole("button", { name: "Actions for Vera" }),
  );
  const checking = within(
    screen.getByRole("dialog", { name: "Remove from team?" }),
  );
  expect(checking.queryByRole("button", { name: "Remove" })).toBeNull();
  expect(change).toHaveBeenCalledTimes(1);
  fireEvent.click(checking.getByRole("button", { name: "Check" }));
  const retry = await checking.findByRole("button", { name: "Remove" });
  expect(check).toHaveBeenCalledTimes(2);
  expect(change).toHaveBeenCalledTimes(1);
  read.mockResolvedValue({ members: [], nextPage: null });
  fireEvent.click(retry);
  await reopened.findByText("Member removed from the team.");
  expect(change).toHaveBeenCalledTimes(2);
});

test("a group-linked team allows removal of bots and keeps its other protections", async () => {
  const { api, viewer } = management({ groupConstrained: true });
  const { read, open } = show(false, api);
  read.mockResolvedValue({
    members: [
      {
        profile: { ...vera, id: viewer, username: "self", firstName: "Self" },
        role: member,
      },
      { profile: lin, role: { ...member, schemeGuest: true } },
      {
        profile: {
          ...vera,
          id: "s".repeat(26),
          username: "admin",
          firstName: "System admin",
        },
        role: member,
        systemAdmin: true,
      },
      {
        profile: {
          ...vera,
          id: "b".repeat(26),
          username: "bot",
          firstName: "Bot",
          isBot: true,
        },
        role: member,
      },
      { profile: vera, role: member },
    ],
    nextPage: null,
  });
  const list = open();
  await list.findByText("@vera");
  for (const name of ["Self", "Lin", "System admin"]) {
    expect(
      list.queryByRole("button", { name: `Actions for ${name}` }),
    ).toBeNull();
  }
  fireEvent.click(list.getByRole("button", { name: "Actions for Vera" }));
  expect(screen.queryByRole("button", { name: "Remove from team" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  fireEvent.click(list.getByRole("button", { name: "Actions for Bot" }));
  expect(screen.getByRole("button", { name: "Remove from team" })).toBeTruthy();
});

test("denial cancels an active missing member check without forgetting its result is unknown", async () => {
  const { api, check, change } = management();
  const { read, open } = show(false, api);
  api.checks.set(vera.id, { kind: "remove" });
  read
    .mockResolvedValueOnce({
      members: [{ profile: lin, role: member }],
      nextPage: 1,
    })
    .mockRejectedValueOnce(
      new ResponseError(new Response(null, { status: 403 })),
    );
  check.mockReturnValueOnce(new Promise<never>(() => {}));
  const list = open();
  fireEvent.click(await list.findByRole("button", { name: "Check actions" }));
  const signal = check.mock.calls[0][1];
  fireEvent.click(list.getByRole("button", { name: "Show more" }));
  await list.findByRole("heading", { name: /You don’t have access/ });
  expect(signal?.aborted).toBe(true);
  expect(api.checks.has(vera.id)).toBe(true);
  expect(change).not.toHaveBeenCalled();
});

test("a missing member check during a pending team search keeps the retry in the header", async () => {
  const { api, change, check } = management();
  const { read, open } = show(false, api);
  api.checks.set(vera.id, { kind: "role", admin: true });
  const result = { members: [{ profile: lin, role: member }], nextPage: null };
  read
    .mockResolvedValueOnce(result)
    .mockReturnValueOnce(new Promise<never>(() => {}))
    .mockRejectedValueOnce(
      new ResponseError(new Response(null, { status: 503 })),
    )
    .mockResolvedValueOnce(result);
  let finish!: (state: Awaited<ReturnType<typeof check>>) => void;
  check.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const list = open();
  fireEvent.click(await list.findByRole("button", { name: "Check actions" }));
  fireEvent.change(list.getByRole("searchbox"), { target: { value: "lin" } });
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  finish({ kind: "member", admin: true, guest: false });
  const failure = { name: "Couldn’t update team members" };
  const warning = await list.findByRole("button", failure);
  expect(warning.closest("header")).toBeTruthy();
  fireEvent.click(warning);
  const details = within(screen.getByRole("dialog", failure));
  expect(details.getByText("Couldn’t load the list")).toBeTruthy();
  fireEvent.click(details.getByRole("button", { name: "Try again" }));
  await list.findByText("@lin");
  expect(change).not.toHaveBeenCalled();
  expect(check).toHaveBeenCalledOnce();
});
