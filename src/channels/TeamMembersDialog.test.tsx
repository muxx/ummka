import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { ResponseError } from "../../vendor/mattermost/index.js";
import { isMobile } from "../build-platform.ts";
import { channelProfile } from "../mattermost/channel-profiles.ts";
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

function show(compact = false) {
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
        <TeamMembersDialog
          account={{ readTeamMemberDirectory: read }}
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
        />,
      );
      return within(screen.getByRole("dialog", { name: "Team members" }));
    },
  };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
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
  expect(document.activeElement).toBe(search);
  const admin = await dialog.findByText("Admin");
  const name = admin.closest(".team-member-name");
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
  await dialog.findByText("You don’t have access to the team members.");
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
