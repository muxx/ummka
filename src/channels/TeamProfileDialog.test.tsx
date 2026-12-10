import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { TeamProfileDialog } from "./TeamProfileDialog.tsx";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import "./workspace-dom.test-utils.ts";

const teamId = "t".repeat(26);
const original = { displayName: "Winter", description: "Current description" };
afterEach(cleanup);

function show() {
  const account = {
    readTeamProfile: vi.fn<WorkspaceConnection["readTeamProfile"]>(),
    patchTeamProfile: vi.fn<WorkspaceConnection["patchTeamProfile"]>(),
  };
  const refresh = vi
    .fn<(signal: AbortSignal) => Promise<boolean>>()
    .mockResolvedValue(true);
  render(<button type="button">Team menu</button>);
  const opener = screen.getByRole<HTMLButtonElement>("button", {
    name: "Team menu",
  });
  return {
    account,
    opener,
    refresh,
    open() {
      const view = render(
        <TeamProfileDialog
          account={account}
          teamId={teamId}
          allowed
          online
          language="en"
          opener={opener}
          refresh={refresh}
          close={() => view.unmount()}
          sessionIssue={vi.fn()}
        />,
      );
      return within(screen.getByRole("dialog", { name: "Team settings" }));
    },
  };
}

test("checks an uncertain save without repeating it and refreshes the team menu", async () => {
  const { account, open, opener, refresh } = show();
  account.readTeamProfile
    .mockResolvedValueOnce(original)
    .mockResolvedValueOnce({
      ...original,
      displayName: "Snow",
    });
  account.patchTeamProfile.mockResolvedValueOnce({ kind: "unconfirmed" });
  const dialog = open();
  const save = await dialog.findByRole("button", { name: "Save" });
  const name = dialog.getByRole<HTMLInputElement>("textbox", {
    name: "Team name",
  });
  fireEvent.change(name, { target: { value: "Snow" } });
  fireEvent.click(save);
  const check = await dialog.findByRole("button", { name: "Check" });
  expect(name.readOnly).toBe(true);
  expect(document.activeElement).toBe(check);
  fireEvent.click(check);
  await waitFor(() => {
    expect(screen.queryByRole("dialog", { name: "Team settings" })).toBeNull();
  });
  expect(refresh).toHaveBeenCalledOnce();
  expect(account.patchTeamProfile).toHaveBeenCalledExactlyOnceWith(
    teamId,
    { displayName: "Snow" },
    expect.any(AbortSignal),
  );
  expect(account.readTeamProfile).toHaveBeenCalledTimes(2);
  expect(document.activeElement).toBe(opener);
});

test("keeps the edited field when the server reports other values", async () => {
  const { account, open, refresh } = show();
  account.readTeamProfile
    .mockResolvedValueOnce(original)
    .mockResolvedValueOnce({
      displayName: "Spring",
      description: "Updated elsewhere",
    });
  account.patchTeamProfile.mockResolvedValueOnce({ kind: "unconfirmed" });
  const dialog = open();
  const save = await dialog.findByRole("button", { name: "Save" });
  const name = dialog.getByRole<HTMLInputElement>("textbox", {
    name: "Team name",
  });
  fireEvent.change(name, { target: { value: "Snow" } });
  fireEvent.click(save);
  fireEvent.click(await dialog.findByRole("button", { name: "Check" }));
  await dialog.findByText("The server value is “Spring”.");
  expect(name.value).toBe("Snow");
  expect(name.readOnly).toBe(false);
  expect(
    dialog.getByRole<HTMLTextAreaElement>("textbox", { name: "Description" })
      .value,
  ).toBe("Updated elsewhere");
  expect(account.patchTeamProfile).toHaveBeenCalledOnce();
  expect(refresh).not.toHaveBeenCalled();
});

test.each([" Winter ", "   "])(
  "keeps the original name %j in a description-only edit",
  async (displayName) => {
    const { account, open } = show();
    account.readTeamProfile.mockResolvedValueOnce({ ...original, displayName });
    account.patchTeamProfile.mockResolvedValueOnce({
      kind: "applied",
      profile: { displayName, description: "Updated" },
    });
    const dialog = open();
    const save = await dialog.findByRole("button", { name: "Save" });
    fireEvent.change(dialog.getByRole("textbox", { name: "Description" }), {
      target: { value: "Updated" },
    });
    fireEvent.click(save);
    expect(account.patchTeamProfile).toHaveBeenCalledExactlyOnceWith(
      teamId,
      { description: "Updated" },
      expect.any(AbortSignal),
    );
  },
);

test.each([true, false])(
  "refreshes the confirmed name while keeping a conflicted description open, first refresh %s",
  async (firstRefresh) => {
    const { account, open, opener, refresh } = show();
    account.readTeamProfile.mockResolvedValueOnce(original).mockResolvedValue({
      displayName: "Snow",
      description: "Updated elsewhere",
    });
    refresh.mockResolvedValueOnce(firstRefresh);
    account.patchTeamProfile.mockResolvedValueOnce({ kind: "unconfirmed" });
    const dialog = open();
    const save = await dialog.findByRole("button", { name: "Save" });
    const description = dialog.getByRole<HTMLTextAreaElement>("textbox", {
      name: "Description",
    });
    fireEvent.change(dialog.getByRole("textbox", { name: "Team name" }), {
      target: { value: "Snow" },
    });
    fireEvent.change(description, { target: { value: "My draft" } });
    fireEvent.click(save);
    fireEvent.click(await dialog.findByRole("button", { name: "Check" }));
    if (!firstRefresh) {
      await dialog.findByText("Couldn’t update the team menu. Check again.");
      expect(description.readOnly).toBe(true);
      fireEvent.click(dialog.getByRole("button", { name: "Check" }));
    }
    await dialog.findByText("The server value is “Updated elsewhere”.");
    expect(refresh).toHaveBeenCalledTimes(firstRefresh ? 1 : 2);
    expect(description.value).toBe("My draft");
    fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    expect(document.activeElement).toBe(opener);
    expect(account.patchTeamProfile).toHaveBeenCalledOnce();
  },
);
