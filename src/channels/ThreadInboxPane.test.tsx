import "./workspace-dom.test-utils.ts";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useRef, useState, useSyncExternalStore } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ResponseError } from "../../vendor/mattermost/index.js";
import {
  type FollowedPageRead,
  publishFollowedThreads,
} from "../mattermost/account-followed-threads.ts";
import { DisplayPreferences } from "./display-preferences.ts";
import { ThreadInboxPane, ThreadInboxRefresh } from "./ThreadInboxPane.tsx";
import type { ThreadInboxPlace } from "./thread-inbox.ts";
import { openThreadInbox } from "./thread-inbox.ts";
import type {
  ThreadInboxModel,
  ThreadInboxRow,
} from "./use-workspace-thread-inbox.ts";

const room = "c".repeat(26),
  team = "t".repeat(26),
  user = "u".repeat(26);
function item(key: string, message: string): ThreadInboxRow {
  const id = key.repeat(26);
  return {
    id,
    lastReplyAt: 30,
    lastViewedAt: 0,
    unreadReplies: 0,
    unreadMentions: 0,
    isUrgent: false,
    replyCount: 2,
    participantIds: [],
    post: {
      id,
      userId: user,
      channelId: room,
      rootId: null,
      message,
      messageSource: null,
      type: "",
      hashtags: "",
      isPinned: false,
      createAt: 1,
      updateAt: 1,
      editAt: 0,
    },
  };
}
function Harness({
  model,
  visible,
  place,
  restoring,
}: {
  visible?: boolean;
  restoring?: boolean;
  model: ThreadInboxModel;
  place?: ThreadInboxPlace;
}) {
  const state = useSyncExternalStore(model.subscribe, model.getSnapshot);
  const scroller = useRef<HTMLDivElement>(null);
  const [applied, didRestoreViewport] = useState<ThreadInboxPlace>();
  return (
    <>
      <header>
        <h1>Threads</h1>
        {visible !== false && (
          <ThreadInboxRefresh
            model={model}
            scroller={scroller}
            online
            state={state}
            language="en"
          />
        )}
      </header>
      <ThreadInboxPane
        scroller={scroller}
        model={model}
        visible={visible}
        selected={place?.id}
        finishListReturn={() => {}}
        returnViewport={
          place && applied === place
            ? "applied"
            : state.page.status === "ready" && !restoring
              ? "ready"
              : "waiting"
        }
        didRestoreViewport={didRestoreViewport}
        place={place}
        state={state}
        locale="en"
        author={() => ({ name: "River" })}
        channel={() => "# Engineering"}
        choose={() => {}}
      />
    </>
  );
}
let atEdge: () => void;
beforeEach(() =>
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
        atEdge = () => callback([{ isIntersecting: true }]);
      }
      observe() {}
      disconnect() {}
    },
  ),
);
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
function setup(place?: ThreadInboxPlace, restoring = false, timeZone?: string) {
  const read = vi.fn<FollowedPageRead>();
  const totals = vi.fn(async () => ({
    total: 11,
    totalUnreadThreads: 2,
    totalUnreadMentions: 0,
    totalUnreadUrgentMentions: 0,
  }));
  const model = openThreadInbox(
    {
      publishFollowedThreads: publishFollowedThreads.bind({
        readFollowedThreads: read,
      }),
      readFollowedThreadTotals: totals,
    },
    team,
  );
  const view = render(
    <Harness model={model} place={place} restoring={restoring} />,
    {
      wrapper: timeZone
        ? ({ children }) => (
            <DisplayPreferences
              value={{
                useMilitaryTime: true,
                oneClickReactionsEnabled: false,
                timeZone,
              }}
            >
              {children}
            </DisplayPreferences>
          )
        : undefined,
    },
  );
  return {
    model,
    read,
    totals,
    setVisible: (visible: boolean) =>
      view.rerender(<Harness model={model} visible={visible} />),
    finishedReturn: () =>
      view.rerender(<Harness model={model} place={place} />),
  };
}

test("a reply on today's account date shows its clock across device midnight", async () => {
  const now = vi
    .spyOn(Date, "now")
    .mockReturnValue(Date.UTC(2026, 6, 2, 0, 30));
  try {
    const { model, read } = setup(undefined, false, "Europe/Moscow");
    const row = {
      ...item("a", "Yesterday on the device"),
      lastReplyAt: Date.UTC(2026, 6, 1, 22, 30),
    };
    read.mockResolvedValue({ items: [row], nextBefore: null });
    await act(() => model.show("followed"));
    const discussion = await screen.findByRole("button", {
      name: /Yesterday on the device/,
    });
    expect(discussion.querySelector("time")?.textContent).toBe("01:30");
  } finally {
    now.mockRestore();
  }
});

test("the first read waits one visible second per tab, independently of totals", () => {
  vi.useFakeTimers();
  const model = openThreadInbox(
    {
      publishFollowedThreads: () => new Promise(() => {}),
      readFollowedThreadTotals: () => new Promise(() => {}),
    },
    team,
  );
  const view = render(<Harness model={model} />);
  act(() => {
    void model.show("followed");
  });
  const advance = (ms: number) =>
    act(() => {
      vi.advanceTimersByTime(ms);
    });
  const status = () => within(screen.getByRole("tabpanel")).getByRole("status");
  const followed = status();
  advance(999);
  expect(followed.textContent).toBe("");
  advance(1);
  expect(screen.getByText("Loading messages…")).toBe(followed);
  fireEvent.click(screen.getByRole("tab", { name: /^Unread/ }));
  expect(status().textContent).toBe("");
  advance(990);
  view.rerender(<Harness model={model} visible={false} />);
  advance(5000);
  view.rerender(<Harness model={model} />);
  advance(999);
  expect(status().textContent).toBe("");
  advance(1);
  expect(
    screen.getAllByRole("status").filter((node) => node.textContent),
  ).toEqual([status()]);
  expect(status().textContent).toBe("Loading messages…");
  act(() => model.close());
});

test.each(["followed", "unread"] as const)(
  "a slow %s refresh announces once in the header without moving the reader",
  async (tab) => {
    const { model, read } = setup();
    const row = { ...item("a", "Current discussion"), unreadReplies: 1 };
    const page = { items: [row], nextBefore: null };
    read.mockResolvedValue(page);
    await act(() => model.show(tab));
    const list = screen.getByRole("tabpanel");
    const current = within(list).getByRole("button", {
      name: /Current discussion/,
    });
    current.focus();
    list.scrollTop = 120;
    const children = list.childElementCount;
    vi.useFakeTimers();
    let resolve!: (value: typeof page) => void;
    read.mockReturnValueOnce(
      new Promise<typeof page>((accept) => {
        resolve = accept;
      }),
    );
    let refresh!: Promise<void>;
    act(() => {
      refresh = model.refreshReadState();
    });
    const status = within(screen.getByRole("banner")).getByRole("status");
    act(() => {
      vi.advanceTimersByTime(4999);
    });
    expect(status.textContent).toBe("");
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.getByText("Updating the list…")).toBe(status);
    expect(list.childElementCount).toBe(children);
    expect(list.scrollTop).toBe(120);
    expect(document.activeElement).toBe(current);
    await act(async () => {
      resolve(page);
      await refresh;
    });
    expect(status.textContent).toBe("");
    expect(document.activeElement).toBe(current);
    act(() => model.close());
  },
);

test("a confirmed empty list stays visible while refreshing and reports failures immediately", async () => {
  const { model, read } = setup();
  vi.useFakeTimers();
  read.mockResolvedValueOnce({ items: [], nextBefore: null });
  await act(() => model.show("followed"));
  const empty = screen.getByText("No followed threads yet.");
  let fail!: (error: Error) => void;
  read.mockReturnValueOnce(
    new Promise((_, reject) => {
      fail = reject;
    }),
  );
  let refresh!: Promise<void>;
  act(() => {
    refresh = model.refreshReadState();
  });
  act(() => {
    vi.advanceTimersByTime(5000);
  });
  expect(empty.isConnected).toBe(true);
  expect(screen.queryByText("Loading messages…")).toBeNull();
  const status = screen.getByText("Updating the list…");
  await act(async () => {
    fail(Error("network"));
    await refresh;
  });
  expect(status.isConnected).toBe(false);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(
    within(screen.getByRole("banner")).getByRole("button", {
      name: "Couldn’t update discussions",
    }),
  ).toBeTruthy();
  expect(empty.isConnected).toBe(true);
  act(() => model.close());
});

test("a slow next page keeps progress at the edge and the header quiet", async () => {
  const { model, read } = setup();
  const row = item("a", "First");
  read
    .mockResolvedValueOnce({ items: [row], nextBefore: row.id })
    .mockReturnValueOnce(new Promise(() => {}));
  await act(() => model.show("followed"));
  vi.useFakeTimers();
  act(() => {
    void model.loadMore();
  });
  act(() => {
    vi.advanceTimersByTime(6000);
  });
  expect(
    within(screen.getByRole("banner")).getByRole("status").textContent,
  ).toBe("");
  expect(
    screen.getByRole("tabpanel").querySelector(".page-edge--inbox"),
  ).toBeTruthy();
  expect(screen.queryByText("Loading messages…")).toBeNull();
  act(() => model.close());
});

test("keeps all Markdown heading levels bold in thread previews", async () => {
  const { model, read } = setup();
  const headings = [
    "# Release [guide](https://example.test/guide)",
    "## Review *notes*",
    "### Check `logs`",
    "#### Schedule",
    "##### Samples",
    "###### Follow-up",
    "Setext heading\n--------------",
  ];
  const row = {
    ...item(
      "a",
      ["Opening paragraph.", ...headings, "Closing paragraph."].join("\n\n"),
    ),
    unreadReplies: 2,
  };
  read.mockResolvedValue({ items: [row], nextBefore: null });
  await act(() => model.show("followed"));
  for (const tab of [/^Followed threads/u, /^Unread/u]) {
    fireEvent.click(screen.getByRole("tab", { name: tab }));
    await screen.findByRole("tab", { name: tab, selected: true });
    const entry = await screen.findByRole("button", {
      name: /Opening paragraph\. Release guide/,
    });
    const preview = entry.querySelector(".inbox-excerpt");
    expect(preview?.textContent).toBe(
      "Opening paragraph. Release guide Review notes Check logs Schedule Samples Follow-up Setext heading Closing paragraph.",
    );
    const bold = [...(preview?.querySelectorAll("strong") ?? [])].map(
      (node) => node.textContent,
    );
    expect(bold).toEqual([
      "Release",
      "guide",
      "Review",
      "notes",
      "Check",
      "logs",
      "Schedule",
      "Samples",
      "Follow-up",
      "Setext heading",
    ]);
    expect(preview?.querySelector("strong > em")?.textContent).toBe("notes");
    expect(preview?.querySelector("strong > code")?.textContent).toBe("logs");
    expect(entry.querySelector("a, h1, h2, h3, h4, h5, h6")).toBeNull();
  }
  act(() => model.close());
});

test("keeps accepted entries when the edge fails and gives the first new discussion focus after keyboard retry", async () => {
  const { model, read } = setup(),
    a = item("a", "First"),
    hidden = { ...item("b", "Private body"), post: null },
    c = item("c", "Next **visible** discussion");
  read
    .mockResolvedValueOnce({ items: [a, hidden], nextBefore: hidden.id })
    .mockRejectedValueOnce(Error("network"))
    .mockResolvedValueOnce({ items: [c], nextBefore: null });
  await act(() => model.show("followed"));
  const first = screen.getByRole("button", { name: /First/ });
  expect(screen.queryByText("Private body")).toBeNull();
  await act(async () => {
    atEdge();
    atEdge();
  });
  expect(screen.getByRole("alert").textContent).toContain(
    "Couldn’t load earlier discussions",
  );
  expect(first.isConnected).toBe(true);
  expect(read).toHaveBeenCalledTimes(2);
  const retry = screen.getByRole("button", { name: "Try again" });
  retry.focus();
  fireEvent.click(retry);
  const last = await screen.findByRole("button", {
    name: /Next visible discussion/,
  });
  await waitFor(() => expect(document.activeElement).toBe(last));
  expect(read.mock.calls.map(([q]) => q.before)).toEqual([
    undefined,
    hidden.id,
    hidden.id,
  ]);
  expect(
    screen.getByText("Earlier discussions loaded. End of the list."),
  ).toBeTruthy();
});
test.each(["followed", "unread"] as const)(
  "keyboard pagination keeps its original boundary when a remote read changes %s",
  async (tab) => {
    const { model, read } = setup();
    const first = { ...item("a", "First"), lastReplyAt: 50 };
    const last = { ...item("d", "Last visible"), lastReplyAt: 40 };
    const older = { ...item("b", "First older discussion"), lastReplyAt: 35 };
    const second = { ...item("c", "Second older discussion"), lastReplyAt: 30 };
    const recent = { ...item("n", "Newer discussion"), lastReplyAt: 60 };
    const sameTime = {
      ...item("e", "Same time as the old cursor"),
      lastReplyAt: 40,
    };
    const shifted = tab === "unread" ? [sameTime, older] : [recent, first];
    const cursor = shifted[1].id;
    let finish!: (value: Awaited<ReturnType<FollowedPageRead>>) => void;
    const held = new Promise<Awaited<ReturnType<FollowedPageRead>>>(
      (resolve) => {
        finish = resolve;
      },
    );
    read
      .mockResolvedValueOnce({ items: [first, last], nextBefore: last.id })
      .mockReturnValueOnce(held)
      .mockResolvedValueOnce({ items: shifted, nextBefore: cursor })
      .mockResolvedValueOnce({
        items: tab === "unread" ? [second] : [last, older],
        nextBefore: null,
      });
    await act(() => model.show(tab));
    const button = screen.getByRole("button", {
      name: "Show earlier discussions",
    });
    button.focus();
    fireEvent.click(button);
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    expect(
      screen
        .getByText("Loading discussions…")
        .closest(".page-edge--list[data-loading]"),
    ).toBeTruthy();
    try {
      await act(() => model.refreshReadState());
      expect(read.mock.calls.map(([query]) => query.before)).toEqual([
        undefined,
        last.id,
        undefined,
        cursor,
      ]);
      const row = screen.getByRole("button", {
        name: /First older discussion/,
      });
      await waitFor(() => expect(document.activeElement).toBe(row));
    } finally {
      await act(async () => finish({ items: [], nextBefore: null }));
    }
  },
);

test("keyboard pagination passes newer pages until an older available discussion appears", async () => {
  const { model, read } = setup();
  const first = { ...item("a", "Original boundary"), lastReplyAt: 40 };
  const newer = { ...item("n", "New discussion"), lastReplyAt: 50 };
  const hidden = { ...item("h", "Hidden"), lastReplyAt: 35, post: null };
  const older = { ...item("o", "Older discussion"), lastReplyAt: 30 };
  let release!: () => void;
  read
    .mockResolvedValueOnce({ items: [first], nextBefore: first.id })
    .mockImplementationOnce(async () => {
      await new Promise<void>((done) => {
        release = done;
      });
      return { items: [older], nextBefore: null };
    })
    .mockResolvedValueOnce({ items: [newer], nextBefore: newer.id })
    .mockResolvedValueOnce({ items: [first], nextBefore: first.id })
    .mockResolvedValueOnce({ items: [hidden], nextBefore: hidden.id })
    .mockResolvedValueOnce({ items: [older], nextBefore: null });
  await act(() => model.show("unread"));
  const button = screen.getByRole("button", {
    name: "Show earlier discussions",
  });
  button.focus();
  fireEvent.click(button);
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  try {
    await act(() => model.refreshReadState());
    const row = screen.getByRole("button", { name: /Older discussion/ });
    await waitFor(() => expect(document.activeElement).toBe(row));
  } finally {
    await act(async () => release());
  }
});

test("keyboard pagination retains the focus transfer when the refreshing socket retires", async () => {
  const { model, read } = setup();
  const first = { ...item("a", "First"), lastReplyAt: 40 };
  const earlier = { ...item("e", "Earlier discussion"), lastReplyAt: 30 };
  let release!: () => void;
  const held = new Promise<void>((done) => {
    release = done;
  });
  const heldPage = async () => {
    await held;
    return { items: [first], nextBefore: null };
  };
  read
    .mockResolvedValueOnce({ items: [first], nextBefore: first.id })
    .mockImplementationOnce(heldPage)
    .mockImplementationOnce(heldPage)
    .mockResolvedValueOnce({ items: [first], nextBefore: first.id })
    .mockResolvedValueOnce({ items: [earlier], nextBefore: null });
  await act(() => model.show("followed"));
  const button = screen.getByRole("button", {
    name: "Show earlier discussions",
  });
  button.focus();
  fireEvent.click(button);
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  const delivery = new AbortController();
  try {
    await act(async () => {
      void model.refreshReadState(delivery.signal);
    });
    expect(read).toHaveBeenCalledTimes(3);
    await act(async () => delivery.abort());
    await act(() => model.refreshReadState());
    const row = screen.getByRole("button", { name: /Earlier discussion/ });
    await waitFor(() => expect(document.activeElement).toBe(row));
  } finally {
    await act(async () => release());
  }
});

test.each(["read", "unfollow", "follow"] as const)(
  "a local %s confirmation resumes the requested earlier page and its keyboard focus",
  async (action) => {
    const { model, read } = setup();
    const first = { ...item("a", "First"), lastReplyAt: 40 };
    const denied = { ...item("r", "Unavailable discussion"), lastReplyAt: 45 };
    const newer = { ...item("n", "Newer"), lastReplyAt: 50 };
    const earlier = { ...item("e", "Earlier discussion"), lastReplyAt: 30 };
    let release!: () => void;
    const held = new Promise<void>((done) => {
      release = done;
    });
    read
      .mockResolvedValueOnce({ items: [denied, first], nextBefore: first.id })
      .mockImplementationOnce(async () => {
        await held;
        return { items: [], nextBefore: null };
      })
      .mockResolvedValueOnce({ items: [newer, denied], nextBefore: denied.id })
      .mockResolvedValueOnce({ items: [earlier], nextBefore: null });
    await act(() => model.show("followed"));
    act(() => model.revokeRoot(denied.id));
    const button = screen.getByRole("button", {
      name: "Show earlier discussions",
    });
    button.focus();
    fireEvent.click(button);
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    try {
      await act(() => {
        if (action === "follow") return model.confirmFollow();
        if (action === "unfollow") return model.confirmUnfollow(first.id);
        return model.confirmRead({ ...first, lastViewedAt: 50 });
      });
      const row = screen.getByRole("button", { name: /Earlier discussion/ });
      await waitFor(() => expect(document.activeElement).toBe(row));
      expect(
        screen.queryByRole("button", { name: /Unavailable discussion/ }),
      ).toBeNull();
    } finally {
      await act(async () => release());
    }
  },
);

test.each(["follow", "read during pagination"] as const)(
  "a keyboard retry repeats the failed first page after %s",
  async (action) => {
    const { model, read } = setup();
    const first = { ...item("a", "Original"), lastReplyAt: 40 };
    const newer = { ...item("n", "Newly followed"), lastReplyAt: 50 };
    const earlier = { ...item("e", "Earlier discussion"), lastReplyAt: 30 };
    read.mockResolvedValueOnce({ items: [first], nextBefore: first.id });
    await act(() => model.show("followed"));
    let release: (() => void) | undefined;
    if (action !== "follow") {
      read.mockImplementationOnce(async () => {
        await new Promise<void>((done) => {
          release = done;
        });
        return { items: [], nextBefore: null };
      });
      const edge = screen.getByRole("button", {
        name: "Show earlier discussions",
      });
      edge.focus();
      fireEvent.click(edge);
      await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    }
    read
      .mockRejectedValueOnce(Error("offline"))
      .mockResolvedValueOnce({ items: [newer, first], nextBefore: first.id })
      .mockResolvedValueOnce({ items: [earlier], nextBefore: null });
    try {
      await act(() =>
        action === "follow"
          ? model.confirmFollow()
          : model.confirmRead({ ...first, lastViewedAt: 50 }),
      );
      if (action === "follow") {
        const warning = screen.getByRole("button", {
          name: "Couldn’t update discussions",
        });
        warning.focus();
        fireEvent.click(warning);
      }
      const retry = screen.getByRole("button", { name: "Try again" });
      retry.focus();
      fireEvent.click(retry);
      await screen.findByRole("button", { name: /Newly followed/ });
      const requests = read.mock.calls.map(([q]) => q.before);
      expect(requests.slice(action === "follow" ? 1 : 2)).toEqual(
        action === "follow"
          ? [undefined, undefined]
          : [undefined, undefined, first.id],
      );
      if (action !== "follow")
        await waitFor(() =>
          expect(document.activeElement).toBe(
            screen.getByRole("button", { name: /Earlier discussion/ }),
          ),
        );
    } finally {
      await act(async () => release?.());
    }
  },
);

test.each(["retry", "another row", "tab"] as const)(
  "a remote refresh replacing the pagination retry respects focus on %s",
  async (destination) => {
    const { model, read } = setup();
    const first = { ...item("a", "Original discussion"), lastReplyAt: 40 };
    const earlier = { ...item("e", "Earlier discussion"), lastReplyAt: 30 };
    let release!: () => void;
    const held = new Promise<void>((done) => {
      release = done;
    });
    read
      .mockResolvedValueOnce({ items: [first], nextBefore: first.id })
      .mockRejectedValueOnce(Error("offline"))
      .mockImplementationOnce(async () => {
        await held;
        return { items: [first], nextBefore: first.id };
      })
      .mockResolvedValueOnce({ items: [earlier], nextBefore: null });
    await act(() => model.show("followed"));
    const button = screen.getByRole("button", {
      name: "Show earlier discussions",
    });
    button.focus();
    fireEvent.click(button);
    const retry = await screen.findByRole("button", { name: "Try again" });
    await waitFor(() => expect(document.activeElement).toBe(retry));
    let refreshed!: Promise<void>;
    await act(async () => {
      refreshed = model.refreshReadState();
    });
    const selected =
      destination === "another row"
        ? screen.getByRole("button", { name: /Original discussion/ })
        : screen.getByRole("tab", { name: "Followed threads" });
    if (destination !== "retry") selected.focus();
    await act(async () => {
      release();
      await refreshed;
    });
    const older = screen.getByRole("button", { name: /Earlier discussion/ });
    await waitFor(() =>
      expect(document.activeElement).toBe(
        destination === "retry" ? older : selected,
      ),
    );
  },
);

test.each(["more", "end", "empty", "another control"] as const)(
  "a passive page refresh preserves the unactivated pagination control: %s",
  async (outcome) => {
    const { model, read } = setup();
    const row = item("a", "Current discussion");
    let release!: () => void;
    const held = new Promise<void>((done) => {
      release = done;
    });
    read
      .mockResolvedValueOnce({ items: [row], nextBefore: row.id })
      .mockImplementationOnce(async () => {
        await held;
        return {
          items: outcome === "empty" ? [] : [row],
          nextBefore: outcome === "more" ? row.id : null,
        };
      });
    await act(() => model.show("followed"));
    const more = () =>
      screen.getByRole("button", { name: "Show earlier discussions" });
    more().focus();
    let refresh!: Promise<void>;
    await act(async () => {
      refresh = model.refreshReadState(new AbortController().signal);
    });
    const panel = screen.getByRole("tabpanel");
    expect(document.activeElement).toBe(more());
    expect(more().getAttribute("aria-disabled")).toBe("true");
    const tab = screen.getByRole("tab", { selected: true });
    if (outcome === "another control") tab.focus();
    await act(async () => {
      release();
      await refresh;
    });
    const target =
      outcome === "another control"
        ? tab
        : outcome === "more"
          ? more()
          : outcome === "empty"
            ? panel
            : screen.getByRole("button", { name: /Current discussion/ });
    expect(document.activeElement).toBe(target);
    expect(read).toHaveBeenCalledTimes(2);
  },
);

test.each([
  ["counts", false],
  ["counts", true],
  ["page", false],
  ["page", true],
] as const)(
  "a passive refresh restores the %s retry focus unless the user moves it (moved: %s)",
  async (kind, move) => {
    const row = item("a", "Recovered discussion");
    const page = { items: [row], nextBefore: null };
    const counts = {
      total: 1,
      totalUnreadThreads: 0,
      totalUnreadMentions: 0,
      totalUnreadUrgentMentions: 0,
    };
    const read = vi.fn<FollowedPageRead>().mockResolvedValue(page);
    const totals = vi.fn(async () => counts);
    const model = openThreadInbox(
      {
        publishFollowedThreads: publishFollowedThreads.bind({
          readFollowedThreads: read,
        }),
        readFollowedThreadTotals: totals,
      },
      team,
    );
    render(<Harness model={model} />);
    const request = kind === "counts" ? totals : read;
    request.mockRejectedValueOnce(Error("offline"));
    await act(() => model.show("followed"));
    const retry = screen.getByRole("button", {
      name: kind === "counts" ? "Try again to load counts" : "Try again",
    });
    retry.focus();
    let release!: () => void;
    const held = new Promise<void>((done) => {
      release = done;
    });
    if (kind === "counts")
      totals.mockImplementationOnce(async () => {
        await held;
        return counts;
      });
    else
      read.mockImplementationOnce(async () => {
        await held;
        return page;
      });
    let refresh!: Promise<void>;
    await act(async () => {
      refresh = model.refreshReadState(new AbortController().signal);
    });
    expect(document.activeElement).toBe(
      kind === "counts" ? retry : screen.getByRole("tabpanel"),
    );
    const other = screen.getByRole("tab", { name: "Unread" });
    if (move) other.focus();
    await act(async () => {
      release();
      await refresh;
    });
    const expected = move
      ? other
      : kind === "counts"
        ? screen.getByRole("tab", { selected: true })
        : screen.getByRole("button", { name: /Recovered discussion/ });
    expect(document.activeElement).toBe(expected);
    act(() => model.close());
  },
);

test("a page of inaccessible roots keeps the server boundary and a visible attachment-only root can be opened", async () => {
  const { model, read } = setup(),
    hidden = { ...item("b", "Private body"), post: null },
    empty = item("e", "");
  read
    .mockResolvedValueOnce({ items: [hidden], nextBefore: hidden.id })
    .mockResolvedValueOnce({ items: [empty], nextBefore: null });
  await act(() => model.show("followed"));
  expect(
    screen.getByText("No available discussions on this page."),
  ).toBeTruthy();
  expect(screen.queryByText("No followed threads yet.")).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: "Show earlier discussions" }),
  );
  expect(await screen.findByRole("button", { name: /Message/ })).toBeTruthy();
});
test("keeps delayed pages with their own tabs and restores the loaded tab without issuing another request", async () => {
  const { model, read } = setup();
  let first!: (p: Awaited<ReturnType<FollowedPageRead>>) => void;
  read
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          first = resolve;
        }),
    )
    .mockResolvedValueOnce({
      items: [item("c", "Unread only")],
      nextBefore: null,
    });
  act(() => {
    void model.show("followed");
  });
  const followed = screen.getByRole("tab", { name: "Followed threads" });
  followed.focus();
  fireEvent.keyDown(followed, { key: "ArrowRight" });
  const unread = await screen.findByRole("button", { name: /Unread only/ });
  await act(async () =>
    first({ items: [item("a", "Followed only")], nextBefore: null }),
  );
  expect(unread.isConnected).toBe(true);
  expect(screen.queryByText("Followed only")).toBeNull();
  fireEvent.click(followed);
  expect(
    await screen.findByRole("button", { name: /Followed only/ }),
  ).toBeTruthy();
  expect(read).toHaveBeenCalledTimes(2);
});

test.each(["neighbor", "empty", "external focus"] as const)(
  "maintains keyboard focus when revalidation removes a row: %s",
  async (outcome) => {
    const { model, read } = setup();
    const rows = [
      item("a", "Previous discussion"),
      item("b", "Removed discussion"),
      item("c", "Next discussion"),
    ];
    let settle!: (page: Awaited<ReturnType<FollowedPageRead>>) => void;
    read
      .mockResolvedValueOnce({ items: rows, nextBefore: null })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            settle = resolve;
          }),
      );
    await act(() => model.show("followed"));
    const list = screen.getByRole("tabpanel");
    vi.spyOn(list, "getClientRects").mockReturnValue({
      length: 1,
    } as DOMRectList);
    let refresh!: Promise<void>;
    await act(async () => {
      model.hide();
      refresh = model.show("followed");
      await Promise.resolve();
    });
    const removed = screen.getByRole("button", { name: /Removed discussion/ });
    removed.focus();
    expect(document.activeElement).toBe(removed);
    const tab = screen.getByRole("tab", { name: "Followed threads" });
    if (outcome === "external focus") tab.focus();
    await act(async () => {
      settle({
        items: outcome === "empty" ? [] : [rows[2], rows[0]],
        nextBefore: null,
      });
      await refresh;
    });
    expect(removed.isConnected).toBe(false);
    expect(document.activeElement).toBe(
      outcome === "neighbor"
        ? screen.getByRole("button", { name: /Next discussion/ })
        : tab,
    );
  },
);

test("the row keeps one status marker even when discussion actions are unavailable", async () => {
  const { model, read } = setup();
  read.mockResolvedValueOnce({
    items: [
      {
        ...item("a", "Last exact value"),
        unreadReplies: 99,
        unreadMentions: 99,
      },
      {
        ...item("b", "Above the limit"),
        unreadReplies: 126,
        unreadMentions: 125,
      },
      { ...item("c", "Unread without mentions"), unreadReplies: 1 },
      item("d", "Already read"),
    ],
    nextBefore: null,
  });
  await act(() => model.show("followed"));
  for (const [message, count, printed] of [
    ["Last exact value", 99, "99"],
    ["Above the limit", 125, "99+"],
  ] as const) {
    const row = screen.getByRole("button", { name: new RegExp(message) });
    const marker = within(row).getByRole("img", { name: `Mentions: ${count}` });
    expect(marker.textContent).toBe(printed);
    expect(marker.parentElement?.parentElement).toBe(row);
    expect(row.querySelector(".inbox-unread-dot")).toBeNull();
  }
  const unread = screen.getByRole("button", {
    name: /Unread without mentions/,
  });
  expect(
    unread.querySelector(".inbox-row-indicator > .inbox-unread-dot"),
  ).not.toBeNull();
  expect(unread.getAttribute("aria-description")).toBe("Unread");
  expect(unread.querySelector(".inbox-mention-count")).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Discussion actions" }),
  ).toBeNull();
  expect(
    screen
      .getByRole("button", { name: /Already read/ })
      .querySelector(".inbox-row-indicator"),
  ).toBeNull();
});

for (const tab of ["followed", "unread"] as const) {
  for (const change of ["insert", "promote"] as const) {
    test.each([
      [0, true],
      [1, true],
      [60, true],
      [0, false],
      [1, false],
      [60, false],
    ] as const)(
      `keeps the top or visible row on ${tab} after ${change} at %i (visible: %s)`,
      async (top, visible) => {
        const { model, read, setVisible } = setup();
        const rows = ["a", "b", "c"].map((key, index) => ({
          ...item(key, "Discussion " + key),
          lastReplyAt: 30 - index,
          unreadReplies: 1,
        }));
        read.mockResolvedValueOnce({ items: rows, nextBefore: null });
        await act(() => model.show(tab));
        const list = screen.getByRole("tabpanel");
        vi.spyOn(list, "getClientRects").mockReturnValue({
          length: 1,
        } as DOMRectList);
        const buttons = () =>
          Array.from(list.querySelectorAll<HTMLElement>("[data-inbox-id]"));
        for (const row of buttons()) {
          vi.spyOn(row, "getBoundingClientRect").mockImplementation(
            () =>
              new DOMRect(
                0,
                buttons().indexOf(row) * 50 - list.scrollTop,
                160,
                50,
              ),
          );
        }
        list.scrollTop = top;
        const focused = buttons()[1];
        focused.focus();
        if (!visible) setVisible(false);
        const first = {
          ...(change === "insert" ? item("d", "Discussion d") : rows[2]),
          lastReplyAt: 40,
          unreadReplies: 1,
        };
        read.mockResolvedValueOnce({
          items: [first, ...rows.filter((row) => row.id !== first.id)],
          nextBefore: null,
        });
        await act(() => model.refreshReadState());
        if (!visible) setVisible(true);
        expect(buttons()[0]?.dataset.inboxId).toBe(first.id);
        expect(list.scrollTop).toBe(top <= 1 ? 0 : top + 50);
        expect(document.activeElement).toBe(focused);
        act(() => model.close());
      },
    );
  }
}

test("a signed read refresh preserves the reader's new position after returning to a saved link", async () => {
  const thread = item("r", "Returned discussion");
  const place: ThreadInboxPlace = {
    tab: "followed",
    id: thread.id,
    index: 0,
    restoreRowLimit: 1,
    position: { top: 10, offset: 0 },
  };
  const { model, read } = setup(place);
  read.mockResolvedValue({ items: [thread], nextBefore: null });
  await act(async () => model.show("followed"));
  const list = screen.getByRole("tabpanel");
  expect(list.scrollTop).toBe(10);
  list.scrollTop = 90;
  await act(async () => model.refreshReadState());
  expect(list.scrollTop).toBe(90);
  act(() => model.close());
});

test("return navigation applies the saved position after fetching its anchor page", async () => {
  const first = item("a", "First page"),
    anchor = item("b", "Returned discussion");
  const place: ThreadInboxPlace = {
    tab: "followed",
    id: anchor.id,
    index: 1,
    restoreRowLimit: 2,
    position: { id: anchor.id, top: 90, offset: 10 },
  };
  const { model, read, finishedReturn } = setup(place, true);
  read
    .mockResolvedValueOnce({ items: [first], nextBefore: first.id })
    .mockResolvedValueOnce({ items: [anchor], nextBefore: null });
  const list = screen.getByRole("tabpanel");
  let top = 0,
    limit = 25;
  Object.defineProperty(list, "scrollTop", {
    get: () => top,
    set: (n: number) => {
      top = Math.min(n, limit);
    },
  });
  await act(() => model.show("followed"));
  limit = 200;
  await act(() => model.loadMore());
  const row = list.querySelector<HTMLElement>(`[data-inbox-id="${anchor.id}"]`);
  if (!row) throw new Error("Missing return anchor");
  vi.spyOn(row, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, 100 - top, 100, 20),
  );
  finishedReturn();
  expect(top).toBe(90);
  act(() => model.close());
});

test.each(["list", "count"] as const)(
  "a shared retry waits for both reads and retries only the remaining %s failure",
  async (remaining) => {
    const { model, read, totals } = setup();
    const page = { items: [item("a", "Retained row")], nextBefore: null };
    read.mockResolvedValue(page);
    await act(() => model.show("followed"));
    const list = screen.getByRole("tabpanel");
    list.scrollTop = 129;
    const row = screen.getByRole("button", { name: /Retained row/ });
    row.focus();
    read.mockRejectedValueOnce(Error("offline"));
    totals.mockRejectedValueOnce(Error("offline"));
    await act(() => model.refreshReadState());
    expect(document.activeElement).toBe(row);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Try again to load counts" }),
    ).toBeNull();
    const trigger = screen.getByRole("button", {
      name: "Couldn’t update threads",
    });
    fireEvent.click(trigger);
    const dialog = screen.getByRole("dialog");
    const retry = within(dialog).getByRole("button", { name: "Try again" });
    let fail!: (e: Error) => void;
    const held = new Promise<never>((_, reject) => {
      fail = reject;
    });
    if (remaining === "list") read.mockReturnValueOnce(held);
    else totals.mockReturnValueOnce(held);
    await act(async () => {
      fireEvent.click(retry);
      fireEvent.click(retry);
    });
    expect(retry.getAttribute("aria-disabled")).toBe("true");
    expect(read).toHaveBeenCalledTimes(3);
    expect(totals).toHaveBeenCalledTimes(3);
    const success =
      remaining === "list" ? "Unread count updated" : "Discussions updated";
    expect(
      within(dialog).getByText(success).closest('[aria-live="polite"]'),
    ).toBeTruthy();
    await act(async () => fail(Error("offline")));
    expect(
      screen.getByRole("dialog", {
        name:
          remaining === "list"
            ? "Couldn’t update discussions"
            : "Couldn’t update the unread count",
      }),
    ).toBe(dialog);
    expect(retry.hasAttribute("aria-disabled")).toBe(false);
    fireEvent.click(retry);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(list);
    expect(read).toHaveBeenCalledTimes(remaining === "list" ? 4 : 3);
    expect(totals).toHaveBeenCalledTimes(remaining === "count" ? 4 : 3);
    expect(list.scrollTop).toBe(129);
    act(() => model.close());
  },
);

test("an automatic retry keeps open details and leaves another tab free of the list failure", async () => {
  const { model, read, totals } = setup();
  const page = { items: [item("a", "Retained row")], nextBefore: null };
  read.mockResolvedValue(page);
  await act(() => model.show("followed"));
  read.mockRejectedValueOnce(Error("offline"));
  await act(() => model.refreshReadState());
  const trigger = screen.getByRole("button", {
    name: "Couldn’t update discussions",
  });
  fireEvent.click(trigger);
  const dialog = screen.getByRole("dialog");
  let fail!: (error: string) => void;
  read.mockReturnValueOnce(
    new Promise((_, reject) => {
      fail = reject;
    }),
  );
  let request!: Promise<void>;
  await act(async () => {
    request = model.refreshReadState();
  });
  expect(screen.getByRole("dialog", { name: "Checking…" })).toBe(dialog);
  await act(async () => {
    fail("history_storage_unavailable");
    await request;
  });
  expect(screen.getByRole("dialog")).toBe(dialog);
  expect(dialog.textContent).toContain(
    "Couldn’t read or save the data on this device.",
  );
  fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
  expect(document.activeElement).toBe(trigger);
  await act(() => model.show("unread"));
  expect(
    screen.queryByRole("button", { name: "Couldn’t update discussions" }),
  ).toBeNull();
  expect(totals).toHaveBeenCalledTimes(3);
  act(() => model.close());
});

test("access loss while retrying dismisses details and removes retained rows", async () => {
  const { model, read } = setup();
  read
    .mockResolvedValueOnce({
      items: [item("a", "Private discussion")],
      nextBefore: null,
    })
    .mockRejectedValueOnce(Error("offline"))
    .mockRejectedValueOnce(
      new ResponseError(new Response(null, { status: 403 })),
    );
  await act(() => model.show("followed"));
  await act(() => model.refreshReadState());
  fireEvent.click(
    screen.getByRole("button", { name: "Couldn’t update discussions" }),
  );
  expect(
    screen.getByRole("button", { name: /Private discussion/ }),
  ).toBeTruthy();
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: "Try again",
    }),
  );
  await screen.findByRole("alert");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(
    screen.queryByRole("button", { name: /Private discussion/ }),
  ).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Couldn’t update discussions" }),
  ).toBeNull();
  act(() => model.close());
});

test("disconnecting an unread count retry keeps details until a confirmed result", async () => {
  const { model, read, totals } = setup();
  read.mockResolvedValue({
    items: [item("a", "Retained row")],
    nextBefore: null,
  });
  await act(() => model.show("followed"));
  totals.mockRejectedValueOnce(Error("offline"));
  await act(() => model.refreshReadState());
  fireEvent.click(
    screen.getByRole("button", { name: "Couldn’t update the unread count" }),
  );
  const dialog = screen.getByRole("dialog");
  const button = within(dialog).getByRole("button", { name: "Try again" });
  let reject!: (e: Error) => void;
  totals.mockReturnValueOnce(
    new Promise<never>((_, r) => {
      reject = r;
    }),
  );
  await act(async () => {
    fireEvent.click(button);
  });
  expect(screen.getByRole("dialog", { name: "Checking…" })).toBe(dialog);
  act(() => model.disconnect());
  await act(async () => reject(Error("late")));
  expect(
    screen.getByRole("dialog", { name: "Couldn’t update the unread count" }),
  ).toBe(dialog);
  expect(model.getSnapshot().totals.value?.totalUnreadThreads).toBe(2);
  expect(button.hasAttribute("aria-disabled")).toBe(false);
  await act(() => model.refreshReadState());
  expect(screen.queryByRole("dialog")).toBeNull();
  act(() => model.close());
});

test("returning to a pending list retry keeps the shared action busy after a count failure", async () => {
  const { model, read, totals } = setup();
  read.mockResolvedValue({
    items: [item("a", "Retained row")],
    nextBefore: null,
  });
  await act(() => model.show("followed"));
  read.mockRejectedValueOnce(Error("offline"));
  totals.mockRejectedValueOnce(Error("offline"));
  await act(() => model.refreshReadState());
  fireEvent.click(
    screen.getByRole("button", { name: "Couldn’t update threads" }),
  );
  const retry = within(screen.getByRole("dialog")).getByRole("button", {
    name: "Try again",
  });
  let reject!: (e: Error) => void;
  read.mockReturnValueOnce(
    new Promise<never>((_, r) => {
      reject = r;
    }),
  );
  totals.mockRejectedValueOnce(Error("offline"));
  await act(async () => {
    fireEvent.click(retry);
  });
  expect(retry.getAttribute("aria-disabled")).toBe("true");
  await act(() => model.show("unread"));
  expect(retry.hasAttribute("aria-disabled")).toBe(false);
  await act(async () => {
    void model.show("followed");
  });
  expect(retry.getAttribute("aria-disabled")).toBe("true");
  const attempts = totals.mock.calls.length;
  await act(async () => {
    fireEvent.click(retry);
  });
  expect(totals).toHaveBeenCalledTimes(attempts);
  await act(async () => reject(Error("offline")));
  expect(retry.hasAttribute("aria-disabled")).toBe(false);
  act(() => model.close());
});

test("a replacement after following updates the header cause without creating an earlier-page failure", async () => {
  const { model, read } = setup();
  read.mockResolvedValue({
    items: [item("a", "Retained row")],
    nextBefore: null,
  });
  await act(() => model.show("followed"));
  read.mockRejectedValueOnce(Error("offline"));
  await act(() => model.refreshReadState());
  read.mockRejectedValueOnce("history_storage_unavailable");
  await act(() => model.confirmFollow());
  expect(model.getSnapshot().page.refreshFailure).toBe("storage");
  expect(screen.queryByText(/load earlier discussions/)).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: "Couldn’t update discussions" }),
  );
  const dialog = screen.getByRole("dialog");
  expect(dialog.textContent).toContain("on this device");
  await act(async () => {
    fireEvent.click(within(dialog).getByRole("button", { name: "Try again" }));
  });
  expect(read).toHaveBeenCalledTimes(4);
  expect(screen.queryByRole("dialog")).toBeNull();
  act(() => model.close());
});

test.each(["follow", "refresh"])(
  "a retained list keeps its page boundary through %s failure and header retry",
  async (source) => {
    const { read, model } = setup();
    const a = item("a", "Loaded discussion");
    const page = { items: [a], nextBefore: a.id };
    let reject!: (e: Error) => void;
    let finish!: () => void;
    read
      .mockResolvedValueOnce(page)
      .mockImplementationOnce(
        () =>
          new Promise((_, fail) => {
            reject = fail;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = () => resolve(page);
          }),
      );
    await act(() => model.show("followed"));
    const list = screen.getByRole("tabpanel");
    list.scrollTop = 920;
    const button = screen.getByRole("button", {
      name: "Show earlier discussions",
    });
    const footer = button.closest(".page-edge");
    const caption = footer?.textContent;
    function retained() {
      expect(button.isConnected).toBe(true);
      expect(button.closest(".page-edge")).toBe(footer);
      expect(footer?.textContent).toBe(caption);
      expect(button.getAttribute("aria-disabled")).toBe("true");
      expect(list.scrollTop).toBe(920);
      fireEvent.click(button);
    }
    await act(async () => {
      void (source === "follow"
        ? model.confirmFollow()
        : model.refreshReadState());
    });
    retained();
    await act(async () => reject(Error("network")));
    retained();
    expect(read).toHaveBeenCalledTimes(2);
    fireEvent.click(
      screen.getByRole("button", { name: "Couldn’t update discussions" }),
    );
    await act(async () => {
      fireEvent.click(
        within(screen.getByRole("dialog")).getByRole("button", {
          name: "Try again",
        }),
      );
    });
    retained();
    expect(read).toHaveBeenCalledTimes(3);
    await act(async () => finish());
    expect(button.isConnected).toBe(true);
    expect(button.getAttribute("aria-disabled")).toBeNull();
    expect(list.scrollTop).toBe(920);
    expect(read.mock.calls.map(([q]) => q.before)).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
    act(() => model.close());
  },
);

test("the header retry waits for the post-unfollow count before replacing unread rows", async () => {
  const { model, read, totals } = setup();
  const first = {
    ...item("a", "Unfollowed"),
    unreadReplies: 1,
    lastReplyAt: 50,
  };
  const old = { ...item("b", "Old reply"), unreadReplies: 1 };
  const next = { ...item("c", "Current reply"), unreadReplies: 1 };
  read
    .mockResolvedValueOnce({ items: [first, old], nextBefore: old.id })
    .mockRejectedValueOnce(Error("offline"))
    .mockResolvedValueOnce({ items: [next], nextBefore: null });
  await act(() => model.show("unread"));
  await act(() => model.refreshReadState());
  let release!: () => void;
  totals.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = () =>
          resolve({
            total: 10,
            totalUnreadThreads: 1,
            totalUnreadMentions: 0,
            totalUnreadUrgentMentions: 0,
          });
      }),
  );
  let confirmation!: Promise<void>;
  await act(async () => {
    confirmation = model.confirmUnfollow(first.id);
  });
  await act(() => model.retryPage());
  expect(read).toHaveBeenCalledTimes(2);
  expect(
    screen
      .getByRole("button", { name: "Checking…" })
      .getAttribute("aria-disabled"),
  ).toBe("true");
  await act(async () => {
    release();
    await confirmation;
  });
  expect(read).toHaveBeenCalledTimes(3);
  expect(model.currentMembership(next.id)).toBeTruthy();
  expect(screen.queryByText("Old reply")).toBeNull();
  expect(screen.getByText("Current reply")).toBeTruthy();
  act(() => model.close());
});

test("closing details does not announce a partial success in the header again", async () => {
  const { model, read, totals } = setup();
  read.mockResolvedValue({
    items: [item("a", "Retained row")],
    nextBefore: null,
  });
  await act(() => model.show("followed"));
  read.mockRejectedValueOnce(Error("offline"));
  totals.mockRejectedValueOnce(Error("offline"));
  await act(() => model.refreshReadState());
  fireEvent.click(
    screen.getByRole("button", { name: "Couldn’t update threads" }),
  );
  const dialog = screen.getByRole("dialog");
  let reject!: (e: Error) => void;
  totals.mockReturnValueOnce(
    new Promise<never>((_, fail) => {
      reject = fail;
    }),
  );
  await act(async () => {
    fireEvent.click(within(dialog).getByRole("button", { name: "Try again" }));
  });
  expect(within(dialog).getByText("Discussions updated")).toBeTruthy();
  fireEvent(dialog, new Event("cancel", { cancelable: true }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByText("Discussions updated")).toBeNull();
  await act(async () => reject(Error("offline")));
  act(() => model.close());
});

test("a deferred count retry stays busy until the read receipt is reconciled", async () => {
  const { model, read, totals } = setup();
  const a = { ...item("a", "Unread discussion"), unreadReplies: 1 };
  read.mockResolvedValue({ items: [a], nextBefore: null });
  await act(() => model.show("followed"));
  totals.mockRejectedValueOnce(Error("offline"));
  await act(() => model.refreshReadState());
  let settle!: ReturnType<typeof model.previewReadRow>;
  act(() => {
    settle = model.previewReadRow(a.id, a.lastReplyAt);
  });
  expect(settle).toBeDefined();
  fireEvent.click(
    screen.getByRole("button", { name: "Couldn’t update the unread count" }),
  );
  const retry = within(screen.getByRole("dialog")).getByRole("button", {
    name: "Try again",
  });
  await act(async () => {
    fireEvent.click(retry);
  });
  expect(totals).toHaveBeenCalledTimes(3);
  expect(retry.getAttribute("aria-disabled")).toBe("true");
  await act(async () => {
    fireEvent.click(retry);
  });
  expect(totals).toHaveBeenCalledTimes(3);
  totals.mockRejectedValueOnce(Error("offline"));
  await act(async () => {
    settle?.();
  });
  expect(totals).toHaveBeenCalledTimes(4);
  expect(retry.hasAttribute("aria-disabled")).toBe(false);
  await act(async () => {
    fireEvent.click(retry);
  });
  expect(screen.queryByRole("dialog")).toBeNull();
  act(() => model.close());
});

test.each([false, true])(
  "list refresh details retain the Mattermost cause alongside a device error (%s)",
  async (countFailed) => {
    const { model, read, totals } = setup();
    read.mockResolvedValue({
      items: [item("a", "Retained row")],
      nextBefore: null,
    });
    await act(() => model.show("followed"));
    read.mockRejectedValueOnce(
      new ResponseError(new Response(null, { status: 503 })),
    );
    if (countFailed)
      totals.mockRejectedValueOnce("history_storage_unavailable");
    await act(() => model.refreshReadState());
    fireEvent.click(
      screen.getByRole("button", {
        name: countFailed
          ? "Couldn’t update threads"
          : "Couldn’t update discussions",
      }),
    );
    const detail = screen.getByRole("dialog").textContent;
    expect(detail).toContain("Couldn’t update from Mattermost.");
    expect(detail?.includes("on this device")).toBe(countFailed);
    expect(screen.getByText("Retained row")).toBeTruthy();
    act(() => model.close());
  },
);
