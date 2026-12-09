import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { ResponseError } from "../../vendor/mattermost/index.js";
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
  await dialog.findByText("Admin");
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

test("compact entry focuses the team member heading and a signed refusal leaves no profile rows", async () => {
  const { read, open } = show(true);
  read.mockRejectedValue(
    new ResponseError(new Response(null, { status: 403 })),
  );
  const dialog = open();
  expect(document.activeElement).toBe(
    dialog.getByRole("heading", { name: "Team members" }),
  );
  await dialog.findByText("You don’t have access to the team members.");
  expect(dialog.queryByRole("listitem")).toBeNull();
  expect(dialog.getByRole("searchbox").getAttribute("aria-disabled")).toBe(
    "true",
  );
  expect(read).toHaveBeenCalledOnce();
});
