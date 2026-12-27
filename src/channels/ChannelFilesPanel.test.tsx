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
import { ChannelFilesPanel } from "./ChannelFilesPanel.tsx";
import "./workspace-dom.test-utils.ts";

afterEach(cleanup);
type Props = ComponentProps<typeof ChannelFilesPanel>;
const channelId = "c".repeat(26);
const postId = "p".repeat(26);
function setup(online = true, history?: Props["history"]) {
  const read = vi
    .fn<Props["account"]["readFileSearchPage"]>()
    .mockResolvedValue({
      items: [{ id: "f".repeat(26), channelId, postId, name: "Release.pdf" }],
      isEnd: true,
      firstInaccessibleFileTime: 0,
    });
  const props: Props = {
    account: {
      readChannelIdentity: vi.fn(),
      readFileSearchPage: read,
      readChannelFile: vi.fn(),
    },
    online,
    history,
    teamId: "t".repeat(26),
    channelId,
    language: "en",
    name: "# Releases",
    hidden: false,
    back: vi.fn(),
    close: vi.fn(),
    channelDenied: vi.fn(),
    sessionIssue: vi.fn(),
    showMessage: vi.fn(),
  };
  const view = render(<ChannelFilesPanel {...props} />);
  return {
    read,
    showMessage: props.showMessage,
    setOnline: (online: boolean) =>
      view.rerender(<ChannelFilesPanel {...props} online={online} />),
  };
}
const jump = { name: "Go to message" };
const reconnect = "The list will load when the connection returns";

test("offline channel files keep their position and focus with the connection status in the subtitle", async () => {
  const { read, setOnline, showMessage } = setup();
  const button = await screen.findByRole("button", jump);
  const body = button.closest<HTMLElement>("[data-channel-files]");
  if (!body) throw Error("Missing file list");
  // jsdom has no layout. Give the reading anchor a visible row on refresh.
  const row = button.closest("li");
  if (!row) throw Error("Missing file row");
  vi.spyOn(body, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 320, 480),
  );
  vi.spyOn(row, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 40, 320, 64),
  );
  body.scrollTop = 230;
  button.focus();
  setOnline(false);
  expect(screen.queryByText(reconnect)).toBeNull();
  expect(
    screen.getByText("Offline · # Releases").closest("header"),
  ).toBeTruthy();
  expect(within(body).getByRole("status").textContent).toBe(
    "Offline. Showing previously loaded files.",
  );
  expect(read).toHaveBeenCalledOnce();
  expect(body.scrollTop).toBe(230);
  expect(document.activeElement).toBe(button);
  setOnline(true);
  await waitFor(() => expect(body.hasAttribute("aria-busy")).toBe(false));
  expect(screen.getByText("# Releases").closest("header")).toBeTruthy();
  expect(within(body).getByRole("status").textContent).toBe("");
  expect(read.mock.calls.map(([q]) => q.page)).toEqual([0, 0]);
  expect(body.scrollTop).toBe(230);
  expect(document.activeElement).toBe(button);
  fireEvent.click(button);
  expect(showMessage).toHaveBeenCalledWith(postId, button);
});

test("cold offline files explain reconnect and a later refusal removes retained rows", async () => {
  const { read, setOnline } = setup(false);
  expect(screen.getByText(reconnect)).toBeTruthy();
  expect(read).not.toHaveBeenCalled();
  setOnline(true);
  await screen.findByRole("button", jump);
  setOnline(false);
  read.mockRejectedValueOnce(
    new ResponseError(new Response(null, { status: 403 })),
  );
  setOnline(true);
  await screen.findByText("No access to channel files");
  expect(screen.queryByRole("button", jump)).toBeNull();
  expect(screen.queryByText("Offline · # Releases")).toBeNull();
  expect(read).toHaveBeenCalledTimes(2);
});

test("keeps a deep refresh retry open through the first-page fallback", async () => {
  const file = { id: "x".repeat(26), channelId, postId, name: "Previous.pdf" };
  const { read, setOnline } = setup(
    false,
    new Map([
      [
        channelId,
        {
          query: "",
          pages: [{ page: 2, rows: [file], next: null }],
          place: { index: 0, offset: 0, ids: [file.id], visible: 1 },
        },
      ],
    ]),
  );
  let rejectFirst!: (reason: Error) => void;
  read
    .mockRejectedValueOnce(Error("offline"))
    .mockResolvedValueOnce({
      items: [],
      isEnd: true,
      firstInaccessibleFileTime: 0,
    })
    .mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectFirst = reject;
        }),
    );
  setOnline(true);
  const failure = { name: "Couldn’t update the file list" };
  fireEvent.click(await screen.findByRole("button", failure));
  const dialog = screen.getByRole("dialog", failure);
  const heading = within(dialog).getByRole("heading", failure);
  const detail = dialog.querySelector("p");
  expect.assert(detail);
  const previous = detail.textContent;
  const restart = detail.dataset.reserve;
  expect(restart).toContain("from the beginning");
  expect(heading.dataset.reserve).toBe("Checking…");
  const retry = within(dialog).getByRole("button", { name: "Try again" });
  // A pointer click in macOS WebKit does not focus a plain button.
  within(dialog).getByRole("button", { name: "Close" }).focus();
  fireEvent.click(retry, { detail: 1 });
  expect(document.activeElement).toBe(retry);
  await waitFor(() => expect(read).toHaveBeenCalledTimes(3));
  expect(screen.getByRole("dialog", { name: "Checking…" })).toBe(dialog);
  expect(heading.dataset.reserve).toBe(failure.name);
  expect(detail.textContent).toBe(restart);
  expect(detail.dataset.reserve).toBe(previous);
  expect(document.activeElement).toBe(retry);
  expect(retry.getAttribute("aria-disabled")).toBe("true");
  expect(screen.queryByText("Previous.pdf")).toBeNull();
  fireEvent.click(retry);
  await act(async () => rejectFirst(Error("still offline")));
  expect(read).toHaveBeenCalledTimes(3);
  expect(screen.getByRole("dialog", failure)).toBe(dialog);
  expect(detail.textContent).toBe(restart);
  expect(detail.dataset.reserve).toBe(previous);
  expect(heading.dataset.reserve).toBe("Checking…");
  expect(within(dialog).getByRole("button", { name: "Try again" })).toBe(retry);
  expect(within(dialog).queryByText(/Showing the previous list/)).toBeNull();
  expect(document.activeElement).toBe(retry);
  fireEvent.click(retry);
  await screen.findByRole("button", jump);
  expect(dialog.isConnected).toBe(false);
  expect(read.mock.calls.map(([q]) => q.page)).toEqual([2, 2, 0, 0]);
});
