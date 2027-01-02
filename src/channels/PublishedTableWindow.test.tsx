import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { channelProfile } from "../mattermost/channel-profiles.ts";
import { ChannelFieldText } from "./ChannelFieldText.tsx";
import { PostBodyDisclosure } from "./PostBodyDisclosure.tsx";
import { HashtagSearch } from "./PublishedHashtag.tsx";
import {
  type MentionProfiles,
  PublishedMentionProfiles,
} from "./PublishedMention.tsx";
import { PublishedPostBody } from "./PublishedPostBody.tsx";
import { PublishedLinkNavigation } from "./PublishedPostLink.tsx";
import {
  PublishedReaderWindow,
  PublishedTableScreen,
  usePublishedReaderWindow,
} from "./PublishedReaderWindow.tsx";
import { copyPublishedSelection } from "./published-selection-copy.ts";
import { searchPostRanges } from "./search-post-highlight.ts";
import "./workspace-dom.test-utils.ts";

vi.mock("../build-platform.ts", () => ({
  isAndroid: true,
  targetPlatform: "android",
  isMobile: true,
  usesMacOSOverlay: false,
}));

const policy = vi.hoisted(() => ({
  observe: vi.fn<(report: (allowed: boolean) => void) => () => void>(
    () => () => {},
  ),
}));
vi.mock("../device/clipboard-policy.ts", () => ({
  observeClipboardAllowed: policy.observe,
}));

const large = [
  "| A | B | C | D |",
  "| :- | :-: | -: | - |",
  "| 1 | 2 | 3 | 4 |",
  "| 5 | 6 | 7 | 8 |",
  "| 9 | 10 | 11 | 12 | **Extra** |",
].join("\n");
const small = "| Solo |\n| - |\n| `short` |";

function Workspace({
  message,
  scope = "channel",
  locale = "en",
  inThread,
  mentions,
}: {
  message: string;
  scope?: string;
  locale?: "en" | "ru";
  inThread?: boolean;
  mentions?: MentionProfiles;
}) {
  const tables = usePublishedReaderWindow(scope, "# Release");
  return (
    <PublishedReaderWindow value={tables.value}>
      <PublishedMentionProfiles value={mentions ?? null}>
        <PublishedPostBody
          message={message}
          source={mentions ? { message } : undefined}
          locale={locale}
          authorName="Ada"
          inThread={inThread}
        />
      </PublishedMentionProfiles>
      <PublishedTableScreen reader={tables} />
    </PublishedReaderWindow>
  );
}

function resize(width: number) {
  vi.stubGlobal("innerWidth", width);
  fireEvent.resize(window);
}

function expectPreview(rows: number, columns: number) {
  const grid = within(screen.getByRole("table"));
  expect(grid.getAllByRole("row")).toHaveLength(rows);
  expect(grid.getAllByRole("columnheader")).toHaveLength(columns);
}

function preview() {
  return screen.getByRole("table").closest(".post-table-preview");
}

beforeEach(() => document.addEventListener("copy", copyPublishedSelection));
afterEach(() => {
  document.removeEventListener("copy", copyPublishedSelection);
  cleanup();
  policy.observe.mockClear();
  vi.restoreAllMocks();
});

test("an Android channel dialog renders nested code and tables without a workspace reader", () => {
  const quote = [large, "", "```text", ":wave:", "```"]
    .join("\n")
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
  render(
    <ChannelFieldText source={quote} locale="en" channel="Release" inDialog />,
  );
  expect(screen.getByRole("table").closest(".post-table-preview")).toBeNull();
  expect(screen.getByText("Extra").closest("td")).not.toBeNull();
  expect(screen.getByText(":wave:").closest("pre")).not.toBeNull();
  expect(
    screen.queryByRole("button", { name: /Open (table|code)/u }),
  ).toBeNull();
});

test.each([320, 383, 384, 390])(
  "caps the rows including headings and columns at %d logical pixels",
  (width) => {
    resize(width);
    render(<Workspace message={large} />);
    const limit = width < 384 ? 3 : 4;
    expectPreview(limit, limit);
    expect(screen.queryByText("Extra")).toBeNull();
    expect(preview()?.hasAttribute("data-more-rows")).toBe(limit === 3);
    expect(preview()?.hasAttribute("data-more-columns")).toBe(true);
  },
);

test.each([
  {
    message: small,
    rows: false,
    columns: false,
  },
  {
    message: "| A |\n| - |\n| 1 |\n| 2 |\n| 3 |",
    rows: true,
    columns: false,
  },
  {
    message: "| A | B | C | D |\n| - | - | - | - |\n| 1 | 2 | 3 | 4 |",
    rows: false,
    columns: true,
  },
])(
  "indicates exactly the clipped axes for $message",
  ({ message, rows, columns }) => {
    resize(320);
    render(<Workspace message={message} />);
    const frame = preview();
    expect(frame?.hasAttribute("data-more-rows")).toBe(rows);
    expect(frame?.hasAttribute("data-more-columns")).toBe(columns);
    expect(screen.getByRole("button", { name: /^Open table:/ })).toBeTruthy();
  },
);

test("shows the right edge cue for six columns on a tablet", () => {
  resize(820);
  render(
    <Workspace
      message={"| A | B | C | D | E | F |\n| - | - | - | - | - | - |"}
    />,
  );
  expectPreview(1, 6);
  expect(preview()?.hasAttribute("data-more-rows")).toBe(false);
  expect(preview()?.hasAttribute("data-more-columns")).toBe(true);
});

test("selects one table, returns focus, and recomputes its preview after resize", async () => {
  resize(320);
  render(<Workspace message={`${small}\n\n${large}`} />);
  const [first, second] = screen.getAllByRole<HTMLButtonElement>("button", {
    name: /^Open table:/,
  });
  fireEvent.click(second);
  let dialog = screen.getByRole("dialog", { name: "Table" });
  const full = within(dialog);
  expect(full.getAllByRole("table")).toHaveLength(1);
  expect(full.queryByText("short")).toBeNull();
  expect(
    full.getByRole("cell", { name: "Extra" }).firstElementChild?.tagName,
  ).toBe("STRONG");
  expect(full.getByRole("columnheader", { name: "C" }).style.textAlign).toBe(
    "right",
  );
  expect(document.activeElement).toBe(
    full.getByRole("region", { name: "Table" }),
  );
  resize(820);
  expect(full.getAllByRole("row")).toHaveLength(4);
  fireEvent(dialog, new Event("cancel", { cancelable: true }));
  await waitFor(() => expect(document.activeElement).toBe(second));
  expect(
    within(screen.getAllByRole("table")[1]).getByText("Extra"),
  ).toBeTruthy();
  fireEvent.click(first);
  dialog = screen.getByRole("dialog", { name: "Table" });
  expect(within(dialog).getAllByRole("table")).toHaveLength(1);
  expect(
    within(dialog).getByRole("cell", { name: "short" }).firstElementChild
      ?.tagName,
  ).toBe("CODE");
  fireEvent.click(within(dialog).getByRole("button", { name: "Back" }));
  await waitFor(() => expect(document.activeElement).toBe(first));
});

test("changes of workspace scope dismiss the open table", () => {
  const { rerender } = render(<Workspace message={large} />);
  fireEvent.click(
    screen.getByRole("button", { name: "Open table: 4 rows, 5 columns" }),
  );
  expect(screen.getByRole("dialog")).toBeTruthy();
  rerender(<Workspace message={small} scope="thread" />);
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("candidate channel fields register people without borrowing the selected channel’s groups", () => {
  const register = vi.fn();
  const scope: MentionProfiles = {
    account: {
      lifetime: new AbortController().signal,
    } as MentionProfiles["account"],
    register,
    route: "directory",
    userId: "u".repeat(26),
    online: true,
    unmatched: () => true,
    groupChannel: "selected",
    person: () => undefined,
    group: (name, channel) =>
      channel === "selected" ? { id: "g".repeat(26), handle: name } : undefined,
    destination: {
      format: "username",
      directory: { value: null, status: "loading" },
      refresh: vi.fn(),
      choose: vi.fn(),
      sessionIssue: vi.fn(),
    },
    dialog: vi.fn(),
  };
  const { container } = render(
    <PublishedMentionProfiles value={scope}>
      <ChannelFieldText
        source="Ask @ops"
        locale="en"
        channel="Candidate"
        channelId="candidate"
        inDialog
      />
    </PublishedMentionProfiles>,
  );
  expect(register).toHaveBeenCalledWith("ops", "candidate");
  expect(container.textContent).toBe("Ask @ops");
  expect(container.querySelector('[data-kind="group"]')).toBeNull();
});

test("a published table previews mention names passively and uses the live post scope after opening", async () => {
  let clipboardPolicy!: (allowed: boolean) => void;
  policy.observe.mockImplementationOnce((report) => {
    clipboardPolicy = report;
    report(true);
    return () => {};
  });
  const vera = channelProfile({
    id: "a".repeat(26),
    username: "vera",
    firstName: "Vera",
    lastName: "North",
  });
  const mentions: MentionProfiles = {
    account: {
      lifetime: new AbortController().signal,
    } as MentionProfiles["account"],
    route: "thread",
    userId: "b".repeat(26),
    online: true,
    register: vi.fn(),
    unmatched: () => false,
    groupChannel: undefined,
    person: (name) => (name === "vera" ? vera : undefined),
    group: () => undefined,
    destination: {
      format: "full_name",
      directory: { value: null, status: "loading" },
      refresh: vi.fn(),
      choose: vi.fn(),
      sessionIssue: vi.fn(),
    },
    dialog: vi.fn(),
  };
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(
    function (this: HTMLElement) {
      return this.tagName === "TABLE" ? 600 : 300;
    },
  );
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      if (this.classList.contains("post-body-disclosure-content"))
        return new DOMRect(0, 0, 390, 900);
      if (this.classList.contains("post-body-disclosure-viewport"))
        return new DOMRect(0, 0, 390, 464);
      if (this.classList.contains("post-table-preview-grid"))
        return new DOMRect(5, 350, 300, 300);
      const handle = this.parentElement?.dataset.disclosureMention;
      if (handle === "sample")
        return this.closest("strong")
          ? new DOMRect(480, 380, 0, 0)
          : new DOMRect(20, 500, 0, 0);
      return new DOMRect(
        handle === "side" ? 480 : 20,
        handle === "below" ? 700 : 380,
        0,
        0,
      );
    },
  );
  vi.stubGlobal("innerHeight", 820);
  const text =
    "| Owner |\n| --- |\n| **@vera** confirmed |" +
    "\n| @below @side **@sample** @sample |" +
    "\n| filler |".repeat(12) +
    "\n| @reader |";
  const { rerender } = render(
    <Workspace message={text} mentions={mentions} />,
    {
      wrapper: ({ children }) => (
        <PostBodyDisclosure locale="en">{children}</PostBodyDisclosure>
      ),
    },
  );
  expect(mentions.register).not.toHaveBeenCalledWith(
    "sample",
    mentions.groupChannel,
  );
  expect(mentions.register).toHaveBeenCalledWith("vera", mentions.groupChannel);
  for (const handle of ["below", "side"]) {
    expect(screen.getByText("@" + handle)).toBeTruthy();
    expect(mentions.register).not.toHaveBeenCalledWith(
      handle,
      mentions.groupChannel,
    );
  }
  expect(mentions.register).not.toHaveBeenCalledWith(
    "reader",
    mentions.groupChannel,
  );
  expect(screen.queryByText("@reader")).toBeNull();
  const opener = screen.getByRole("button", { name: /^Open table:/u });
  const table = screen.getByRole("table");
  const mini = within(table);
  expect(mini.getByText("@Vera North")).toBeTruthy();
  expect(searchPostRanges(table, /vera/gu).map(String)).toEqual([
    "@Vera North",
  ]);
  expect(searchPostRanges(table, /@vera confirmed/gu).map(String)).toEqual([
    "@Vera North confirmed",
  ]);
  expect(mini.queryByRole("button")).toBeNull();

  fireEvent.click(opener);
  const dialog = within(screen.getByRole("dialog", { name: "Table" }));
  expect(
    dialog.getByRole("button", { name: "@Vera North" }).closest("strong"),
  ).toBeTruthy();
  expect(mentions.register).toHaveBeenCalledWith(
    "reader",
    mentions.groupChannel,
  );
  for (const handle of ["below", "side", "sample"])
    expect(mentions.register).toHaveBeenCalledWith(
      handle,
      mentions.groupChannel,
    );
  const cell = dialog.getByRole("cell", { name: "@Vera North confirmed" });
  const selection = document.getSelection();
  if (!selection) throw Error("Missing document selection");
  function copy() {
    const range = document.createRange();
    range.selectNodeContents(cell);
    selection?.removeAllRanges();
    selection?.addRange(range);
    const event = new Event("copy", { bubbles: true, cancelable: true });
    const setData = vi.fn();
    Object.defineProperty(event, "clipboardData", { value: { setData } });
    cell.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    return setData;
  }
  expect(copy()).toHaveBeenCalledWith(
    "text/html",
    expect.stringMatching(/>@vera<.* confirmed/u),
  );
  expect(selection.toString()).toBe("@Vera North confirmed");
  act(() => clipboardPolicy(false));
  expect(copy()).not.toHaveBeenCalled();
  selection.removeAllRanges();
  rerender(
    <Workspace
      message={text}
      mentions={{ ...mentions, person: () => undefined }}
    />,
  );
  expect(dialog.queryByRole("button", { name: "@Vera North" })).toBeNull();
  expect(dialog.getByRole("cell", { name: "@vera confirmed" })).toBeTruthy();
  fireEvent.click(dialog.getByRole("button", { name: "Back" }));
  await waitFor(() => expect(document.activeElement).toBe(opener));
  expect(screen.queryByRole("dialog", { name: "Table" })).toBeNull();

  fireEvent.click(opener);
  expect(screen.getByRole("dialog", { name: "Table" })).toBeTruthy();
  // The reader closes if the containing message disappears in the same route.
  rerender(
    <Workspace message="Message without a table." mentions={mentions} />,
  );
  expect(screen.queryByRole("dialog", { name: "Table" })).toBeNull();
});

test("announces the authored dimensions and displays Russian thread context", () => {
  render(<Workspace message={large} locale="ru" inThread />);
  fireEvent.click(
    screen.getByRole("button", {
      name: "Открыть таблицу: 4 строки, 5 столбцов",
    }),
  );
  const dialog = within(screen.getByRole("dialog", { name: "Таблица" }));
  expect(dialog.getByText("Ada · тред в # Release")).toBeTruthy();
  expect(document.activeElement).toBe(
    dialog.getByRole("region", { name: "Таблица" }),
  );
});

test("observes policy while open and only cancels a selection that intersects the table", async () => {
  const stop = vi.fn();
  let changed!: (allowed: boolean) => void;
  policy.observe.mockImplementationOnce((report) => {
    changed = report;
    report(false);
    return stop;
  });
  render(
    <>
      <p>Outside selection</p>
      <Workspace message={small} />
    </>,
  );
  const opener = screen.getByRole("button", { name: /^Open table:/ });
  expect(policy.observe).not.toHaveBeenCalled();
  fireEvent.click(opener);
  const dialog = within(screen.getByRole("dialog", { name: "Table" }));
  const region = dialog.getByRole("region", { name: "Table" });
  expect(region.hasAttribute("data-selection-allowed")).toBe(false);

  const selection = document.getSelection();
  if (!selection) throw Error("The document has no selection");
  const range = document.createRange();
  const select = () => {
    selection.removeAllRanges();
    selection.addRange(range);
  };
  const cell = dialog.getByRole("cell", { name: "short" });
  const copy = () =>
    cell.dispatchEvent(new Event("copy", { bubbles: true, cancelable: true }));
  expect(copy()).toBe(false);
  act(() => changed(true));
  expect(region.hasAttribute("data-selection-allowed")).toBe(true);
  expect(copy()).toBe(true);
  range.selectNodeContents(cell);
  select();
  expect(selection.toString()).toBe("short");
  act(() => changed(false));
  expect(region.hasAttribute("data-selection-allowed")).toBe(false);
  expect(selection.isCollapsed).toBe(true);

  act(() => changed(true));
  range.setStart(dialog.getByText("Ada · # Release"), 0);
  range.setEnd(cell, cell.childNodes.length);
  select();
  expect(selection.toString()).toContain("Ada · # Release");
  expect(selection.toString()).toContain("short");
  act(() => changed(false));
  expect(selection.isCollapsed).toBe(true);

  act(() => changed(true));
  range.selectNodeContents(screen.getByRole("dialog", { name: "Table" }));
  select();
  expect(selection.toString()).toContain("short");
  act(() => changed(false));
  expect(selection.isCollapsed).toBe(true);

  act(() => changed(true));
  range.selectNodeContents(screen.getByText("Outside selection"));
  select();
  act(() => changed(false));
  expect(selection.toString()).toBe("Outside selection");
  selection.removeAllRanges();
  expect(dialog.getByRole("cell", { name: "short" })).toBeTruthy();
  fireEvent.click(dialog.getByRole("button", { name: "Back" }));
  await waitFor(() => expect(document.activeElement).toBe(opener));
  expect(stop).toHaveBeenCalledTimes(1);
  expect(policy.observe).toHaveBeenCalledTimes(1);

  fireEvent.click(opener);
  expect(
    screen
      .getByRole("region", { name: "Table" })
      .hasAttribute("data-selection-allowed"),
  ).toBe(false);
  expect(policy.observe).toHaveBeenCalledTimes(2);
});

test("only the opened mobile table exposes links and their destination", () => {
  const open = vi.fn();
  const serverUrl = "https://chat.example.test/mm";
  render(
    <PublishedLinkNavigation.Provider value={{ serverUrl, open }}>
      <Workspace
        message={"| Status |\n| :- |\n| [**Read note**](/mm/note) |"}
      />
    </PublishedLinkNavigation.Provider>,
  );
  expect(screen.getByRole("cell", { name: "Read note" })).toBeTruthy();
  expect(screen.queryByRole("link")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /^Open table:/ }));
  const link = within(screen.getByRole("dialog", { name: "Table" })).getByRole(
    "link",
    { name: "Read note" },
  );
  expect(link.getAttribute("href")).toBe(serverUrl + "/note");
  expect(link.querySelector("strong")?.textContent).toBe("Read note");
  fireEvent.click(link);
  expect(open).toHaveBeenCalledExactlyOnceWith(serverUrl + "/note", link);
});

test("an Android table searches for the full hashtag after dismissing its reader", async () => {
  resize(390);
  const open = vi.fn(() => expect(screen.queryByRole("dialog")).toBeNull());
  render(
    <HashtagSearch value={{ minimumLength: 5, open }}>
      <PublishedLinkNavigation
        value={{ serverUrl: "https://chat.test", open: vi.fn() }}
      >
        <Workspace
          message={large.replace("1 | 2", "#roadmap | #next")}
          inThread
        />
      </PublishedLinkNavigation>
    </HashtagSearch>,
  );
  expect(screen.queryByRole("link")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /Open table/ }));
  const table = within(await screen.findByRole("dialog"));
  expect(table.queryByRole("link", { name: "#next" })).toBeNull();
  fireEvent.click(table.getByRole("link", { name: "#roadmap" }));
  expect(open).toHaveBeenCalledExactlyOnceWith("#roadmap");
});
