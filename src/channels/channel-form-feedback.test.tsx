import "./workspace-dom.test-utils.ts";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { projectTeamSidebar } from "../mattermost/team-sidebar.ts";
import { CreateTeamChannelDialog } from "./CreateTeamChannelDialog.tsx";
import { EditTeamChannelDialog } from "./EditTeamChannelDialog.tsx";

afterEach(cleanup);

const teamId = "t".repeat(26);
const id = "c".repeat(26);
function snapshot(displayName: string) {
  return {
    status: "ready" as const,
    value: {
      selectedChannel: null,
      data: projectTeamSidebar({
        teamId,
        categories: [],
        channels: [
          {
            channel: {
              id,
              type: "O",
              deleteAt: 0,
              displayName,
              name: "winter",
              header: "",
              purpose: "",
            },
            membership: { channelId: id },
          },
        ],
      }),
    },
  };
}
const state = snapshot("Winter");
const props = {
  teamId,
  language: "en" as const,
  state,
  refresh: vi.fn(),
  dismiss: vi.fn(),
  sessionIssue: vi.fn(),
};
function changeTitle() {
  fireEvent.change(screen.getByRole("textbox", { name: "Channel name" }), {
    target: { value: "Summer" },
  });
}
const pending = () => new Promise<never>(() => {});

test("creating a channel keeps the footer steady if the connection drops", () => {
  const account = { createTeamChannel: vi.fn(pending) };
  const form = (online: boolean) => (
    <CreateTeamChannelDialog
      {...props}
      account={account}
      choose={vi.fn()}
      createPublic
      createPrivate
      online={online}
    />
  );
  const view = render(form(true));
  changeTitle();
  fireEvent.click(screen.getByRole("button", { name: "Create channel" }));
  expect(account.createTeamChannel).toHaveBeenCalledOnce();
  view.rerender(form(false));
  expect(screen.queryByText(/offline/i)).toBeNull();
});

test("a channel retry keeps the conflict visible until the response, even offline", async () => {
  const account = {
    patchTeamChannel: vi
      .fn()
      .mockResolvedValueOnce({ kind: "unconfirmed" })
      .mockImplementation(pending),
  };
  const form = (online: boolean, data = state) => (
    <EditTeamChannelDialog
      {...props}
      state={data}
      channel={state.value.data.channels[0]}
      account={account}
      online={online}
    />
  );
  const view = render(form(true));
  changeTitle();
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  fireEvent.click(await screen.findByRole("button", { name: "Check" }));
  const peer = snapshot("Peer");
  view.rerender(form(true, peer));
  const retry = await screen.findByRole("button", { name: "Save again" });
  const hint = screen.getByText("Currently on the server: “Peer”");
  const conflict = screen.getByText("The server has different values.");
  fireEvent.click(retry);
  expect(account.patchTeamChannel).toHaveBeenCalledTimes(2);
  expect(hint.isConnected).toBe(true);
  view.rerender(form(false, peer));
  expect(conflict.textContent).toBe("The server has different values.");
  expect(screen.queryByText(/offline/i)).toBeNull();
});

test.each(["Create channel", "Save"])(
  "%s announces a repeated refusal without clearing the previous result",
  async (action) => {
    const refusal = { kind: "refused", refusal: { message: "Not allowed" } };
    let settle!: () => void;
    const write = vi
      .fn()
      .mockResolvedValueOnce(refusal)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            settle = () => resolve(refusal);
          }),
      );
    if (action === "Save")
      render(
        <EditTeamChannelDialog
          {...props}
          account={{ patchTeamChannel: write }}
          channel={state.value.data.channels[0]}
          online
        />,
      );
    else
      render(
        <CreateTeamChannelDialog
          {...props}
          account={{ createTeamChannel: write }}
          createPublic
          createPrivate
          choose={vi.fn()}
          online
        />,
      );
    changeTitle();
    const button = screen.getByRole("button", { name: action });
    fireEvent.click(button);
    const first = await screen.findByText(/Not allowed/);
    const status = first.closest('[role="status"]');
    if (!status) throw Error("Missing live region");
    const mutation = vi.fn();
    const observer = new MutationObserver(mutation);
    observer.observe(status, {
      characterData: true,
      childList: true,
      subtree: true,
    });
    try {
      await act(async () => {
        fireEvent.click(button);
      });
      expect(screen.getByText(/Not allowed/)).toBe(first);
      expect(mutation).not.toHaveBeenCalled();
      await act(async () => settle());
      expect(mutation).toHaveBeenCalled();
      expect(status.textContent).toContain("Not allowed");
    } finally {
      observer.disconnect();
    }
  },
);
