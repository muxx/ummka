import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { ResponseError } from "../../vendor/mattermost/index.js";
import { App } from "../App.tsx";
import "../empty-link-inbox.test-utils.ts";
import type { TeamSidebar } from "../mattermost/team-sidebar.ts";
import { sidebarPreferences } from "../mattermost/workspace-preferences.ts";
import {
  design,
  fixture,
  home,
  other,
  reply,
  root,
  summer,
  user,
  winter,
} from "./navigation-app.test-utils.tsx";

vi.mock("../mattermost/device-launch.ts", () => ({
  getDeviceLaunchContext: vi.fn(),
}));
vi.mock("../mattermost/native-rest.ts", () => ({
  openAccountRestConnection: vi.fn(),
}));

const studio = "z".repeat(26);
type Category = TeamSidebar["data"]["categories"][number];
const category = (
  id: string,
  displayName: string,
  channelIds: string[] = [],
  kind: Category["kind"] = "custom",
): Category => ({
  id,
  kind,
  displayName,
  channelIds,
  sorting: kind === "direct_messages" ? "recent" : "manual",
  collapsed: false,
  muted: false,
});
function start({
  width = 1180,
  manage = false,
  partial = false,
  group = false,
  unreadHome = false,
  extra: initialCategories = [] as Category[],
} = {}) {
  let resizeWorkspace: (() => void) | undefined;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private readonly callback: () => void) {}
      observe(node: HTMLElement) {
        if (!node.classList.contains("workspace-window")) return;
        Object.defineProperty(node, "clientWidth", {
          configurable: true,
          get: () => width,
        });
        resizeWorkspace = this.callback;
        this.callback();
      }
      unobserve() {}
      disconnect() {}
    },
  );
  const { account, view } = fixture({
    group,
    preferences: sidebarPreferences(
      user,
      group
        ? [
            {
              userId: user,
              category: "group_channel_show",
              name: design,
              value: "true",
            },
          ]
        : [],
    ),
  });
  const first = category(studio, "Studio", [home]);
  const remote = new Map<string, Category[]>([
    [winter, [...initialCategories, first]],
  ]);
  const local = new Map(remote);
  const snapshots = account.readTeamSidebar.getMockImplementation();
  const refresh = account.refreshTeamSidebar.getMockImplementation();
  let next = 0;
  account.readTeamSidebar.mockImplementation(async (team) => {
    const snapshot = await snapshots?.(team);
    if (!snapshot) return null;
    const custom = local.get(team) ?? [];
    const favorite = category(
      "favorites",
      "My favorites",
      team === winter ? [other] : [],
      "favorites",
    );
    const claimed = new Set(
      [...custom, favorite].flatMap((row) => row.channelIds),
    );
    return {
      ...snapshot,
      data: {
        ...snapshot.data,
        channels: snapshot.data.channels.map((channel) =>
          unreadHome && channel.id === home
            ? { ...channel, mentionCount: 1, mentionCountRoot: 1 }
            : channel,
        ),
        categories: [
          favorite,
          ...custom,
          ...(group
            ? [
                category(
                  "direct_messages",
                  "Direct messages",
                  [design].filter((id) => !claimed.has(id)),
                  "direct_messages",
                ),
              ]
            : []),
          ...snapshot.data.categories.map((row) => ({
            ...row,
            channelIds: row.channelIds.filter(
              (id) => !claimed.has(id) && (!group || id !== design),
            ),
          })),
        ],
      },
    };
  });
  account.refreshTeamSidebar.mockImplementation(async (...args) => {
    local.set(args[0], remote.get(args[0]) ?? []);
    return refresh?.(...args);
  });
  account.createCustomCategory.mockImplementation(
    async (team, name, requested) => {
      const newId = String(++next).padStart(26, "x");
      const accepted = partial ? requested.slice(0, -1) : [...requested];
      remote.set(team, [
        category(newId, name, accepted),
        ...(remote.get(team) ?? []),
      ]);
      return { id: newId, channelIds: accepted };
    },
  );
  account.removeCustomCategory.mockImplementation(async (team, id) => {
    remote.set(team, remote.get(team)?.filter((row) => row.id !== id) ?? []);
  });
  if (manage) {
    account.readManagedChannelCategories.mockImplementation(async (teamId) => ({
      kind: "available",
      teamId,
      assignments: new Map([[home, "Owners"]]),
    }));
  }
  return {
    account,
    remote,
    local,
    view,
    resize(next: number) {
      act(() => {
        width = next;
        resizeWorkspace?.();
      });
    },
  };
}

function deferred() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { release, promise };
}
async function draft() {
  return screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Message #Home…",
  });
}
const menu = async (name: string) => {
  const opener = await screen.findByRole("button", {
    name: `Actions for ${name}`,
  });
  fireEvent.click(opener);
  return within(screen.getByRole("dialog"));
};
const editor = () =>
  within(screen.getByRole("dialog", { name: "New category" }));
const input = () =>
  editor().getByRole<HTMLInputElement>("textbox", { name: "Category name" });
const save = () => editor().getByRole("button", { name: "Create" });
const fill = (value: string) =>
  fireEvent.change(input(), { target: { value } });
const create = async (name: string) => {
  fireEvent.click(
    (await menu("Channels")).getByRole("button", { name: "New category" }),
  );
  fill(name);
};
const knownCategories = () =>
  within(
    screen.getByRole("region", {
      name: "Channel categories",
    }),
  )
    .getAllByRole("heading", { level: 2 })
    .map((item) => item.textContent);
function onlineChange(online: boolean) {
  act(() => window.dispatchEvent(new Event(online ? "online" : "offline")));
}

test("validates UTF-16, preserves a refused name, and waits for the signed catalog without changing the channel", async () => {
  const { account } = start();
  const existing = await draft();
  fireEvent.change(existing, { target: { value: "Locally unsent text" } });
  const feed = screen.getByRole("region", { name: "Channel messages" });
  feed.scrollTop = 137;
  account.refreshTeamSidebar.mockClear();

  await create(`${"a".repeat(21)}🌌`);
  expect(document.activeElement).toBe(input());
  expect(editor().getByText("23 of 22 — 1 over")).toBeTruthy();
  fireEvent.click(save());
  expect(editor().getByRole("alert").textContent).toContain("Remove 1");
  expect(account.createCustomCategory).not.toHaveBeenCalled();

  const name = `${"a".repeat(20)}🌌`;
  fill(name);
  expect(editor().getByText("22 of 22")).toBeTruthy();
  account.createCustomCategory.mockRejectedValueOnce(
    new ResponseError(new Response(null, { status: 403 })),
  );
  fireEvent.click(save());
  await editor().findByText("The server declined the request. Try again.");
  expect(input().value).toBe(name);
  expect(document.activeElement).toBe(save());
  expect(account.refreshTeamSidebar).not.toHaveBeenCalled();

  const write = deferred();
  const readback = deferred();
  const originalWrite = account.createCustomCategory.getMockImplementation();
  const originalRead = account.refreshTeamSidebar.getMockImplementation();
  account.createCustomCategory.mockImplementationOnce(async (...args) => {
    await write.promise;
    return originalWrite?.(...args) as ReturnType<
      NonNullable<typeof originalWrite>
    >;
  });
  account.refreshTeamSidebar.mockImplementationOnce(async (...args) => {
    await readback.promise;
    return originalRead?.(...args);
  });
  fireEvent.click(save());
  const pending = editor().getByRole("button", { name: "Creating…" });
  expect(pending.getAttribute("aria-disabled")).toBe("true");
  expect(input().readOnly).toBe(true);
  fireEvent.click(pending);
  fireEvent(
    screen.getByRole("dialog"),
    new Event("cancel", { cancelable: true }),
  );
  expect(editor().getByRole("button", { name: "Creating…" })).toBe(pending);
  expect(account.createCustomCategory).toHaveBeenCalledTimes(2);
  await act(async () => write.release());
  expect(account.refreshTeamSidebar).toHaveBeenCalledOnce();
  expect(screen.queryByRole("heading", { name })).toBeNull();
  await act(async () => readback.release());
  const heading = await screen.findByRole("heading", { name });
  expect(knownCategories().slice(0, 3)).toEqual(["Favorites", name, "Studio"]);
  expect(document.activeElement).toBe(heading);
  expect(await draft()).toBe(existing);
  expect(existing.value).toBe("Locally unsent text");
  expect(feed.scrollTop).toBe(137);
});

test("selected channels are sent in panel order, and only the accepted selection leaves its section", async () => {
  const { account } = start({ partial: true });
  await draft();
  const homeRow = within(
    screen.getByRole("region", { name: "Studio" }),
  ).getByRole("button", { name: "Home" });
  const designRow = screen.getByRole("button", { name: "Design" });
  fireEvent.keyDown(designRow, { key: "Enter", ctrlKey: true, metaKey: true });
  expect(homeRow.getAttribute("aria-pressed")).toBe("true");
  expect(designRow.getAttribute("aria-pressed")).toBe("true");
  expect(designRow.hasAttribute("aria-current")).toBe(false);
  const actions = await menu("Design");
  expect(actions.getByText("Selected: 2", { exact: true })).toBeTruthy();
  fireEvent.click(actions.getByRole("button", { name: "Move to…" }));
  fireEvent.click(
    within(screen.getByRole("dialog", { name: "Move to…" })).getByRole(
      "button",
      { name: "New category" },
    ),
  );
  fill("Release");
  fireEvent.click(save());
  const category = await screen.findByRole("region", { name: "Release" });
  expect(account.createCustomCategory).toHaveBeenCalledExactlyOnceWith(
    winter,
    "Release",
    [home, design],
    expect.any(AbortSignal),
  );
  expect(
    within(category)
      .getByRole("button", { name: "Home" })
      .getAttribute("aria-current"),
  ).toBe("page");
  expect(within(category).queryByRole("button", { name: "Design" })).toBeNull();
  expect(designRow.getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByText(/left “Design” in place/)).toBeTruthy();
});

test("a managed channel in a selection disables moving the entire selection", async () => {
  const { account } = start({ manage: true });
  await draft();
  await waitFor(() =>
    expect(
      screen.getByRole("button", {
        name: "Channels in managed categories cannot be added to favorites",
      }),
    ).toBeTruthy(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Design" }), {
    ctrlKey: true,
    metaKey: true,
  });
  const actions = await menu("Design");
  const move = actions.getByRole("button", { name: /Move to/ });
  expect(move.getAttribute("aria-disabled")).toBe("true");
  expect(move.textContent).toContain(
    "Channels in managed categories cannot be moved.",
  );
  fireEvent.click(move);
  expect(screen.queryByRole("dialog", { name: "Move to…" })).toBeNull();
  expect(account.createCustomCategory).not.toHaveBeenCalled();
});

test("a successful delete waits for confirmed membership and leaves the same draft and a neighboring heading", async () => {
  const { account } = start();
  const existing = await draft();
  const readback = deferred();
  const originalRead = account.refreshTeamSidebar.getMockImplementation();
  account.refreshTeamSidebar.mockImplementationOnce(async (...args) => {
    await readback.promise;
    return originalRead?.(...args);
  });
  fireEvent.click(
    (await menu("Studio")).getByRole("button", { name: "Delete category" }),
  );
  const deletion = within(
    screen.getByRole("dialog", { name: "Delete category “Studio”?" }),
  );
  expect(
    deletion.getByText(/“Home” will stay open with its draft/),
  ).toBeTruthy();
  expect(document.activeElement).toBe(
    deletion.getByRole("button", { name: "Cancel" }),
  );
  fireEvent.click(deletion.getByRole("button", { name: "Delete" }));
  await waitFor(() =>
    expect(account.refreshTeamSidebar).toHaveBeenLastCalledWith(
      winter,
      expect.any(AbortSignal),
    ),
  );
  expect(deletion.getByRole("button", { name: "Deleting…" })).toBeTruthy();
  expect(screen.getByRole("region", { name: "Studio" })).toBeTruthy();
  await act(async () => readback.release());
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(account.removeCustomCategory).toHaveBeenCalledExactlyOnceWith(
    winter,
    studio,
    expect.any(AbortSignal),
  );
  const next = screen.getByRole("region", { name: "Channels" });
  expect(document.activeElement).toBe(
    within(next).getByRole("heading", { name: "Channels" }),
  );
  expect(
    within(next)
      .getByRole("button", { name: "Home" })
      .getAttribute("aria-current"),
  ).toBe("page");
  expect(await draft()).toBe(existing);
  expect(existing.value).toBe("Original unfinished draft");
});

test("a lost create is checked through the ordinary reconnect read and reports name presence only", async () => {
  let online = true;
  const network = vi
    .spyOn(navigator, "onLine", "get")
    .mockImplementation(() => online);
  try {
    const { account } = start();
    await draft();
    const actual = account.createCustomCategory.getMockImplementation();
    account.createCustomCategory.mockImplementationOnce(async (...args) => {
      await actual?.(...args);
      throw new TypeError("Connection lost", { cause: "network" });
    });
    await create("Plan");
    fireEvent.click(save());
    const read = await editor().findByRole("button", {
      name: "Check the list",
    });
    expect(document.activeElement).toBe(read);
    const before = account.refreshTeamSidebar.mock.calls.length;
    online = false;
    onlineChange(false);
    fireEvent.click(read);
    expect(editor().getByRole("status").textContent).toContain("No connection");
    expect(account.refreshTeamSidebar).toHaveBeenCalledTimes(before);
    online = true;
    onlineChange(true);
    const done = await editor().findByRole("button", { name: "Done" });
    expect(editor().getByRole("status").textContent).toBe(
      "The server’s category list includes “Plan”.",
    );
    fireEvent.click(done);
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: "Plan" }),
    );
    expect(account.createCustomCategory).toHaveBeenCalledOnce();
    expect(account.refreshTeamSidebar).toHaveBeenCalledTimes(before + 1);
  } finally {
    network.mockRestore();
  }
});

test("reopening a lost create restores the original read-only check instead of a dead end", async () => {
  const { account } = start();
  await draft();
  const actual = account.createCustomCategory.getMockImplementation();
  account.createCustomCategory.mockImplementationOnce(async (...args) => {
    await actual?.(...args);
    throw new TypeError("Response lost", { cause: "network" });
  });
  await create("Projects");
  fireEvent.click(save());
  await editor().findByRole("button", { name: "Check the list" });
  fireEvent.click(editor().getByText("Close", { exact: true }));
  account.refreshTeamSidebar.mockClear();

  await create("projects");
  fireEvent.click(save());
  const review = editor().getByRole("button", { name: "Check the list" });
  expect(input().readOnly).toBe(true);
  expect(input().value).toBe("Projects");
  expect(document.activeElement).toBe(review);
  expect(account.refreshTeamSidebar).not.toHaveBeenCalled();
  fireEvent.click(review);
  const dismiss = await editor().findByRole("button", { name: "Done" });
  expect(editor().getByRole("status").textContent).toBe(
    "The server’s category list includes “Projects”.",
  );
  fireEvent.click(dismiss);
  expect(account.createCustomCategory).toHaveBeenCalledOnce();
  expect(account.refreshTeamSidebar).toHaveBeenCalledOnce();
});

test.each([true, false])(
  "an ordinary retry checks a closed lost create while navigator stays online, written=%s",
  async (written) => {
    const { account } = start();
    const first = deferred();
    account.refreshTeamSidebar.mockImplementationOnce(async () => {
      await first.promise;
      throw new TypeError("Read failed", { cause: "network" });
    });
    const createRemote = account.createCustomCategory.getMockImplementation();
    account.createCustomCategory.mockImplementationOnce(async (...args) => {
      if (written) await createRemote?.(...args);
      throw new TypeError("Response lost", { cause: "network" });
    });
    await draft();
    await create("Waiting");
    fireEvent.click(save());
    await editor().findByRole("button", { name: "Check the list" });
    fireEvent.click(editor().getByText("Close", { exact: true }));
    await act(async () => first.release());
    const failure = screen.getByText(
      "Couldn’t update from Mattermost.",
    ).parentElement;
    if (!failure) throw new Error("Missing workspace retry");
    fireEvent.click(within(failure).getByRole("button", { name: "Try again" }));
    await screen.findAllByText(
      written
        ? "The server’s category list includes “Waiting”."
        : "The updated category list does not include “Waiting”. You can create it again.",
    );
    expect(account.createCustomCategory).toHaveBeenCalledOnce();
    expect(account.refreshTeamSidebar).toHaveBeenCalledTimes(2);

    await create("Waiting");
    fireEvent.click(save());
    if (written) {
      expect(editor().getByRole("alert").textContent).toMatch(/already|name/i);
      expect(account.createCustomCategory).toHaveBeenCalledOnce();
    } else {
      await screen.findByRole("heading", { name: "Waiting" });
      expect(account.createCustomCategory).toHaveBeenCalledTimes(2);
    }
  },
);

test("a response from a catalog request started before a lost create cannot allow a second POST", async () => {
  const { account } = start();
  const old = deferred();
  account.refreshTeamSidebar.mockImplementationOnce(async () => {
    await old.promise;
    return true;
  });
  const createRemote = account.createCustomCategory.getMockImplementation();
  account.createCustomCategory.mockImplementationOnce(async (...args) => {
    await createRemote?.(...args);
    throw new TypeError("Response lost", { cause: "network" });
  });
  await draft();
  await create("Projects");
  fireEvent.click(save());
  await editor().findByRole("button", { name: "Check the list" });
  fireEvent.click(editor().getByText("Close", { exact: true }));
  await act(async () => old.release());
  await create("Projects");
  fireEvent.click(save());
  fireEvent.click(editor().getByRole("button", { name: "Check the list" }));
  await editor().findByRole("button", { name: "Done" });
  expect(account.createCustomCategory).toHaveBeenCalledOnce();
});

test("closing a pending form allows a different name while protecting the original operation and team", async () => {
  const { account } = start();
  await draft();
  const prior = deferred();
  const later = deferred();
  const real = account.createCustomCategory.getMockImplementation();
  account.createCustomCategory
    .mockImplementationOnce(async (...args) => {
      await prior.promise;
      return real?.(...args) as ReturnType<NonNullable<typeof real>>;
    })
    .mockImplementationOnce(async (...args) => {
      await later.promise;
      return real?.(...args) as ReturnType<NonNullable<typeof real>>;
    });
  await create("Проверка");
  fireEvent.click(save());
  fireEvent.click(editor().getByText("Close", { exact: true }));
  await create("Провёрка");
  fireEvent.click(save());
  expect(editor().getByText(/already being created/)).toBeTruthy();
  expect(account.createCustomCategory).toHaveBeenCalledOnce();
  fill("Retro");
  fireEvent.click(save());
  await act(async () => prior.release());
  expect(await screen.findByRole("heading", { name: "Проверка" })).toBeTruthy();
  expect(input().value).toBe("Retro");
  expect(editor().getByRole("button", { name: "Creating…" })).toBeTruthy();
  expect(account.createCustomCategory).toHaveBeenCalledTimes(2);
  fireEvent.click(editor().getByText("Close", { exact: true }));
  const signal = account.createCustomCategory.mock.calls[1]?.at(
    -1,
  ) as AbortSignal;
  fireEvent.click(screen.getByRole("button", { name: "Team menu, Winter" }));
  fireEvent.click(screen.getByRole("button", { name: "Teams and servers" }));
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: "Summer" }),
  );
  await screen.findByRole("heading", { name: "Other", level: 1 });
  expect(signal.aborted).toBe(true);
  const reads = account.refreshTeamSidebar.mock.calls.length;
  await act(async () => later.release());
  expect(account.refreshTeamSidebar).toHaveBeenCalledTimes(reads);
  expect(screen.queryByText(/Retro/)).toBeNull();
  await create("Retro");
  await userEvent.setup().keyboard("{Enter}");
  await screen.findByRole("heading", { name: "Retro" });
  expect(account.createCustomCategory).toHaveBeenLastCalledWith(
    summer,
    "Retro",
    [],
    expect.any(AbortSignal),
  );
});

test.each(["create", "delete"] as const)(
  "a confirmed %s with an old catalog can be reattached to the same read after Close",
  async (operation) => {
    const { account } = start();
    await draft();
    account.refreshTeamSidebar.mockClear();
    account.refreshTeamSidebar.mockResolvedValueOnce(true);
    const creating = operation === "create";
    const name = creating ? "Projects" : "Studio";
    const expectedHeading = `Category “${name}” ${creating ? "created" : "deleted"}`;
    const begin = async () => {
      if (creating) {
        await create(name);
        return save();
      }
      fireEvent.click(
        (await menu(name)).getByRole("button", { name: "Delete category" }),
      );
      return within(screen.getByRole("dialog")).getByRole("button", {
        name: "Delete",
      });
    };
    fireEvent.click(await begin());
    let confirmed = within(
      await screen.findByRole("dialog", { name: expectedHeading }),
    );
    let retry = confirmed.getByRole("button", { name: "Check the list" });
    expect(document.activeElement).toBe(retry);
    expect(retry.hasAttribute("data-danger")).toBe(false);
    expect(confirmed.getByRole("alert").textContent).toBe(
      "Could not update the category list.",
    );
    expect(confirmed.queryByText(/will move/)).toBeNull();
    expect(screen.queryByRole("region", { name })).toBe(
      creating ? null : screen.getByRole("region", { name }),
    );
    if (creating)
      expect(confirmed.getByRole<HTMLInputElement>("textbox").readOnly).toBe(
        true,
      );
    fireEvent.click(confirmed.getByText("Close", { exact: true }));
    fireEvent.click(await begin());
    confirmed = within(
      await screen.findByRole("dialog", { name: expectedHeading }),
    );
    retry = confirmed.getByRole("button", { name: "Check the list" });
    expect(account.refreshTeamSidebar).toHaveBeenCalledOnce();
    const write = creating
      ? account.createCustomCategory
      : account.removeCustomCategory;
    expect(write).toHaveBeenCalledOnce();
    fireEvent.click(retry);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(write).toHaveBeenCalledOnce();
    expect(account.refreshTeamSidebar).toHaveBeenCalledTimes(2);
    const focused = screen.getByRole("heading", {
      name: creating ? name : "Channels",
      level: 2,
    });
    expect(document.activeElement).toBe(focused);
  },
);

test("favorite confirmation leaves a newer visible category intact when the signed catalog is older", async () => {
  const { account } = start();
  await draft();
  const oldCatalog = await account.readTeamSidebar(winter);
  await create("Projects");
  fireEvent.click(save());
  const heading = await screen.findByRole("heading", { name: "Projects" });
  account.readTeamSidebar.mockResolvedValueOnce(oldCatalog);
  fireEvent.click(
    (await menu("Home")).getByRole("button", { name: "Add to favorites" }),
  );
  await screen.findByText("It is unclear whether this channel is in favorites");
  expect(screen.getByRole("heading", { name: "Projects" })).toBe(heading);
  expect(account.moveSidebarChannels).toHaveBeenCalledOnce();
  expect(screen.queryByText("Channel was not added to favorites")).toBeNull();

  const current = await account.readTeamSidebar(winter);
  if (!current) throw new Error("Missing saved categories");
  account.readTeamSidebar.mockResolvedValueOnce({
    ...current,
    data: {
      ...current.data,
      categories: current.data.categories.map((row) => ({
        ...row,
        channelIds:
          row.kind === "favorites"
            ? [...row.channelIds, home]
            : row.channelIds.filter((id) => id !== home),
      })),
    },
  });
  fireEvent.click(
    (await menu("Home")).getByRole("button", { name: "Check favorites" }),
  );
  await screen.findByText("Channel added to favorites");
  expect(
    within(screen.getByRole("region", { name: "Favorites" })).getByRole(
      "button",
      { name: "Home" },
    ),
  ).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Projects" })).toBe(heading);
  expect(account.moveSidebarChannels).toHaveBeenCalledOnce();
});

test("identical late category notes replace the announcement inside the same live region", async () => {
  const { account } = start();
  await draft();
  const copy = "Could not read the list. Try checking again.";
  async function failAfterClose(name: string) {
    const read = deferred();
    account.createCustomCategory.mockRejectedValueOnce(
      new TypeError("Response lost", { cause: "network" }),
    );
    account.refreshTeamSidebar.mockImplementationOnce(async () => {
      await read.promise;
      throw new TypeError("Read failed", { cause: "network" });
    });
    await create(name);
    fireEvent.click(save());
    fireEvent.click(
      await editor().findByRole("button", { name: "Check the list" }),
    );
    fireEvent.click(editor().getByText("Close", { exact: true }));
    await act(async () => read.release());
    const status = screen
      .getAllByRole("status")
      .filter((node) => node.textContent === copy);
    expect(status).toHaveLength(1);
    const [region] = status;
    if (!region) throw new Error("Missing category announcement");
    return region;
  }
  const region = await failAfterClose("Projects");
  const first = region.firstChild;
  expect(await failAfterClose("Topics")).toBe(region);
  expect(region.firstChild).not.toBe(first);
});

test.each([403, 404])(
  "signed catalog refusal (%s) retires the old form and hides its unavailable sidebar",
  async (status) => {
    const { account } = start();
    await draft();
    account.refreshTeamSidebar.mockRejectedValueOnce(
      new ResponseError(new Response(null, { status })),
    );
    await create("Releases");
    fireEvent.click(save());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(account.createCustomCategory).toHaveBeenCalledOnce();
    expect(screen.queryByRole("heading", { name: "Releases" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Actions for Studio" }),
    ).toBeNull();
  },
);

test("a lost DELETE uses the same ID when the person explicitly retries", async () => {
  const { account } = start();
  await draft();
  account.removeCustomCategory.mockRejectedValueOnce(
    new TypeError("Lost", { cause: "network" }),
  );
  account.refreshTeamSidebar.mockClear();
  fireEvent.click(
    (await menu("Studio")).getByRole("button", { name: "Delete category" }),
  );
  const deletion = within(
    screen.getByRole("dialog", { name: "Delete category “Studio”?" }),
  );
  fireEvent.click(deletion.getByRole("button", { name: "Delete" }));
  await deletion.findByText(/may have been deleted/);
  expect(account.removeCustomCategory).toHaveBeenCalledOnce();
  expect(account.refreshTeamSidebar).not.toHaveBeenCalled();
  fireEvent.click(deletion.getByRole("button", { name: "Delete" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(
    account.removeCustomCategory.mock.calls.map((args) => args.slice(0, 2)),
  ).toEqual([
    [winter, studio],
    [winter, studio],
  ]);
  expect(account.refreshTeamSidebar).toHaveBeenCalledOnce();
});

test("category deletion keeps an open thread and both editors alive", async () => {
  const { account } = start();
  const currentRoot = {
    ...root,
    channelId: home,
    threadSummary: {
      replyCount: 1,
      lastReplyAt: reply.createAt,
      participantIds: [user],
    },
  };
  account.readChannelWindow.mockImplementation(async ({ channelId }) => ({
    posts: channelId === home ? [currentRoot] : [],
    newer: { kind: "end" },
    older: { kind: "end" },
    firstInaccessiblePostTime: 0,
  }));
  account.readThreadPage.mockResolvedValue({
    kind: "page",
    root: { ...currentRoot, messageSource: undefined, rootId: "", deleteAt: 0 },
    replies: [
      { ...reply, channelId: home, messageSource: undefined, deleteAt: 0 },
    ],
    next: null,
  });
  const channelDraft = await draft();
  fireEvent.click(
    await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
  );
  const thread = within(
    await screen.findByRole("complementary", { name: "Thread" }),
  );
  const replyDraft = await thread.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Reply in thread…",
  });
  fireEvent.change(replyDraft, { target: { value: "Unsent reply" } });
  const replyRow = await thread.findByText("Exact remote reply");
  fireEvent.click(
    (await menu("Studio")).getByRole("button", { name: "Delete category" }),
  );
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: "Delete" }),
  );
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(await draft()).toBe(channelDraft);
  expect(await thread.findByRole("textbox", { name: "Reply in thread…" })).toBe(
    replyDraft,
  );
  expect(await thread.findByText("Exact remote reply")).toBe(replyRow);
  expect(channelDraft.value).toBe("Original unfinished draft");
  expect(replyDraft.value).toBe("Unsent reply");
});

test("Shift selects the visible range, and each Back returns to the menu item that led there", async () => {
  start();
  await draft();
  const homeRow = within(
    screen.getByRole("region", { name: "Studio" }),
  ).getByRole("button", { name: "Home" });
  const favorite = within(
    screen.getByRole("region", { name: "Favorites" }),
  ).getByRole("button", { name: "Third channel" });
  fireEvent.keyDown(favorite, { key: "Enter", shiftKey: true });
  expect(homeRow.getAttribute("aria-pressed")).toBe("true");
  expect(favorite.getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(
    (await menu("Home")).getByRole("button", { name: "Move to…" }),
  );
  const move = () => within(screen.getByRole("dialog", { name: "Move to…" }));
  fireEvent.click(move().getByRole("button", { name: "New category" }));
  fireEvent.click(editor().getByRole("button", { name: "Cancel" }));
  expect(document.activeElement).toBe(
    move().getByRole("button", { name: "New category" }),
  );
  fireEvent(
    screen.getByRole("dialog", { name: "Move to…" }),
    new Event("cancel", { cancelable: true }),
  );
  const actions = within(screen.getByRole("dialog", { name: "Home" }));
  expect(document.activeElement).toBe(
    actions.getByRole("button", { name: "Move to…" }),
  );
  fireEvent(
    actions.getByRole("button", { name: "Close" }),
    new MouseEvent("click", { bubbles: true }),
  );
  fireEvent.keyDown(homeRow, { key: "Escape" });
  expect(homeRow.hasAttribute("aria-pressed")).toBe(false);
  expect(favorite.hasAttribute("aria-pressed")).toBe(false);
});

const moveMenu = () => within(screen.getByRole("dialog", { name: "Move to…" }));
async function openMove(name: string) {
  fireEvent.click((await menu(name)).getByRole("button", { name: "Move to…" }));
  return moveMenu();
}

function moveInsideCatalog(
  remote: Map<string, Category[]>,
  team: string,
  destination: string,
  ids: readonly string[],
) {
  remote.set(
    team,
    (remote.get(team) ?? []).map((row) => ({
      ...row,
      channelIds: [
        ...(row.id === destination ? ids : []),
        ...row.channelIds.filter((id) => !ids.includes(id)),
      ],
    })),
  );
}

function dragBounds(element: Element, top: number, height: number) {
  vi.spyOn(element, "getBoundingClientRect").mockReturnValue(
    DOMRect.fromRect({ x: 0, y: top, width: 250, height }),
  );
}

function dragPointer(node: Element, type: string, y: number) {
  fireEvent(
    node,
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      isPrimary: true,
      pointerId: 1,
      pointerType: "mouse",
      button: 0,
      clientX: 24,
      clientY: y,
    }),
  );
}

test("a drag only confirms the exact predecessor and never repeats the PUT while checking", async () => {
  const teamsId = "t".repeat(26);
  const { account, remote } = start({
    extra: [category(teamsId, "Teams", [other])],
  });
  const editor = await draft();
  const teams = await screen.findByRole("region", { name: "Teams" });
  const source = within(
    screen.getByRole("region", { name: "Studio" }),
  ).getByRole("button", { name: "Home" });
  const heading = within(teams).getByRole("heading", { name: "Teams" });
  const neighbor = teams.querySelector("button[data-sidebar-room-id]");
  const scroll = teams.closest(".channels-pane-body");
  if (!neighbor || !scroll || !heading.parentElement)
    throw Error("The sidebar geometry fixture is incomplete");
  dragBounds(scroll, 0, 500);
  dragBounds(teams, 120, 80);
  dragBounds(heading.parentElement, 120, 30);
  dragBounds(neighbor, 150, 34);
  dragBounds(source, 234, 33);
  account.moveSidebarChannels.mockImplementation(async (team, id, ids) => {
    // The read sees the intended member, but from a different write position.
    moveInsideCatalog(remote, team, id, ids);
    throw new TypeError("Lost response", { cause: "network" });
  });
  account.refreshTeamSidebar.mockResolvedValueOnce(false);
  fireEvent.change(editor, { target: { value: "Unsent draft" } });

  dragPointer(source, "pointerdown", 250);
  dragPointer(neighbor, "pointermove", 179);
  expect(document.querySelector(".sidebar-drop-line")).not.toBeNull();
  dragPointer(neighbor, "pointerup", 179);
  expect(account.moveSidebarChannels).toHaveBeenCalledExactlyOnceWith(
    winter,
    teamsId,
    [home],
    { after: other },
    expect.any(AbortSignal),
  );
  const check = await screen.findByRole("button", { name: "Check the list" });
  dragPointer(source, "pointerdown", 250);
  dragPointer(neighbor, "pointermove", 179);
  expect(document.querySelector(".sidebar-drag-ghost")).toBeNull();
  dragPointer(neighbor, "pointerup", 179);
  fireEvent.click(check);
  await screen.findAllByText("The move was not confirmed.");
  expect(account.moveSidebarChannels).toHaveBeenCalledOnce();
  expect(await draft()).toBe(editor);
  expect(editor.value).toBe("Unsent draft");
});

test("a pointer release after Escape or after leaving the sidebar never opens or moves a channel", async () => {
  const teamsId = "t".repeat(26);
  const { account } = start({ extra: [category(teamsId, "Teams")] });
  const editor = await draft();
  const teams = await screen.findByRole("region", { name: "Teams" });
  const town = within(screen.getByRole("region", { name: "Studio" })).getByRole(
    "button",
    { name: "Home" },
  );
  const source = within(
    screen.getByRole("region", { name: "Favorites" }),
  ).getByRole("button", { name: "Third channel" });
  const scroll = teams.closest(".channels-pane-body");
  const heading = within(teams).getByRole("heading", {
    name: "Teams",
  }).parentElement;
  if (!scroll || !heading)
    throw Error("The sidebar geometry fixture is incomplete");
  dragBounds(scroll, 0, 500);
  dragBounds(teams, 120, 45);
  dragBounds(heading, 120, 45);
  for (const pressEscape of [true, false]) {
    dragPointer(source, "pointerdown", 75);
    dragPointer(heading, "pointermove", 145);
    expect(document.querySelector(".sidebar-drop-line")).not.toBeNull();
    if (pressEscape) fireEvent.keyDown(source, { key: "Escape" });
    else dragPointer(editor, "pointermove", 600);
    dragPointer(editor, "pointerup", 600);
    fireEvent.click(source, { detail: 1 });
    expect(document.querySelector(".sidebar-drag-ghost")).toBeNull();
    expect(town.getAttribute("aria-current")).toBe("page");
  }
  expect(account.moveSidebarChannels).not.toHaveBeenCalled();
  expect(await draft()).toBe(editor);
});

test("an empty new category is available by keyboard, confirmed by ID, and remembered on reopening", async () => {
  const { account, remote, view } = start();
  const editorBefore = await draft();
  fireEvent.change(editorBefore, { target: { value: "Draft stays in Home" } });
  const feed = screen.getByRole("region", { name: "Channel messages" });
  feed.scrollTop = 93;
  await create("Teams");
  fireEvent.click(save());
  const teams = await screen.findByRole("region", { name: "Teams" });
  expect(within(teams).queryByRole("button", { name: "Home" })).toBeNull();
  const destinationId = remote
    .get(winter)
    ?.find((item) => item.displayName === "Teams")?.id;
  expect(destinationId).toBeTruthy();
  account.moveSidebarChannels.mockImplementation(async (team, id, ids) => {
    moveInsideCatalog(remote, team, id, ids);
  });
  const choices = await openMove("Home");
  expect(
    choices
      .getAllByRole("button")
      .slice(2)
      .map((button) => button.textContent),
  ).toEqual(["Favorites", "Teams", "Studio", "Channels", "New category"]);
  expect(
    choices
      .getByRole("button", { name: "Studio" })
      .getAttribute("aria-current"),
  ).toBe("true");
  expect(document.activeElement).toBe(
    choices.getByRole("button", { name: "Favorites" }),
  );
  await userEvent.keyboard("{ArrowDown}{Enter}");
  await within(teams).findByRole("button", { name: "Home" });
  expect(account.moveSidebarChannels).toHaveBeenCalledExactlyOnceWith(
    winter,
    destinationId,
    [home],
    "menu",
    expect.any(AbortSignal),
  );
  expect(document.activeElement).toBe(
    within(teams).getByRole("button", { name: "Actions for Home" }),
  );
  expect(await draft()).toBe(editorBefore);
  expect(editorBefore.value).toBe("Draft stays in Home");
  expect(feed.scrollTop).toBe(93);

  view.rerender(<App key="confirmed-cold-read" language="en" />);
  const reopened = await screen.findByRole("region", { name: "Teams" });
  expect(
    await within(reopened).findByRole("button", { name: "Home" }),
  ).toBeTruthy();
  fireEvent.click(
    (await openMove("Home")).getByRole("button", {
      name: "Teams",
      current: true,
    }),
  );
  expect(screen.queryByRole("dialog", { name: "Move to…" })).toBeNull();
  expect(account.moveSidebarChannels).toHaveBeenCalledOnce();
});

test("a mixed selection can move to a collapsed personal category in sidebar order", async () => {
  const teamsId = "t".repeat(26);
  const alpha = {
    ...category(teamsId, "Teams", [other]),
    collapsed: true,
    sorting: "alpha" as const,
  };
  const { account, remote } = start({ group: true, extra: [alpha] });
  await draft();
  await screen.findByRole("region", { name: "Teams" });
  const dm = within(
    screen.getByRole("region", { name: "Direct messages" }),
  ).getByRole("button", { name: "Design" });
  const direct = await openMove("Design");
  expect(direct.queryByRole("button", { name: "Channels" })).toBeNull();
  expect(
    direct.getByRole("button", { name: "Direct messages", current: true }),
  ).toBeTruthy();
  fireEvent.click(direct.getByRole("button", { name: "Close" }));
  fireEvent.keyDown(dm, { key: "Enter", ctrlKey: true, metaKey: true });
  const submenu = await openMove("Home");
  expect(submenu.queryByRole("button", { name: "Channels" })).toBeNull();
  expect(submenu.queryByRole("button", { name: "Direct messages" })).toBeNull();
  expect(
    submenu.getByRole("button", { name: "Studio", current: true }),
  ).toBeTruthy();
  account.moveSidebarChannels.mockImplementation(async (team, id, ids) => {
    moveInsideCatalog(remote, team, id, ids);
  });
  fireEvent.click(submenu.getByRole("button", { name: "Teams" }));
  await within(screen.getByRole("region", { name: "Teams" })).findByRole(
    "button",
    { name: "Home" },
  );
  expect(account.moveSidebarChannels).toHaveBeenCalledExactlyOnceWith(
    winter,
    teamsId,
    [home, design],
    "menu",
    expect.any(AbortSignal),
  );
  expect(remote.get(winter)?.[0]).toMatchObject({
    channelIds: [home, design, other],
    collapsed: true,
    sorting: "alpha",
  });
});

test.each(["destination", "selected channel"] as const)(
  "the open move menu recovers keyboard focus when the %s disappears",
  async (missing) => {
    let online = true;
    const network = vi
      .spyOn(navigator, "onLine", "get")
      .mockImplementation(() => online);
    try {
      const teamsId = "t".repeat(26);
      const { account, remote } = start({
        extra: [category(teamsId, "Teams")],
      });
      await draft();
      if (missing === "selected channel") {
        fireEvent.keyDown(
          screen.getByRole("button", { name: "Third channel" }),
          {
            key: "Enter",
            ctrlKey: true,
            metaKey: true,
          },
        );
      }
      const submenu = await openMove("Home");
      if (missing === "selected channel")
        expect(submenu.getByText("Selected: 2")).toBeTruthy();
      submenu.getByRole("button", { name: "Teams" }).focus();

      const read = account.readTeamSidebar.getMockImplementation();
      if (!read) throw Error("Expected the sidebar fixture reader");
      if (missing === "destination") {
        remote.set(
          winter,
          remote.get(winter)?.filter((row) => row.id !== teamsId) ?? [],
        );
      } else {
        account.readTeamSidebar.mockImplementation(async (team) => {
          const saved = await read(team);
          return (
            saved && {
              ...saved,
              data: {
                ...saved.data,
                channels: saved.data.channels.filter(
                  (channel) => channel.id !== other,
                ),
              },
            }
          );
        });
      }
      online = false;
      onlineChange(false);
      online = true;
      onlineChange(true);
      await waitFor(() => {
        expect(submenu.queryByRole("button", { name: "Teams" })).toBeNull();
      });
      if (missing === "selected channel") {
        expect(submenu.getByText("Selected: 2")).toBeTruthy();
        expect(
          submenu.getByText(
            "The category or channels are no longer available.",
          ),
        ).toBeTruthy();
      }
      expect(document.activeElement).toBe(
        submenu.getByRole("button", { name: "Back" }),
      );
      await userEvent.keyboard("{Enter}");
      expect(document.activeElement).toBe(
        within(screen.getByRole("dialog", { name: "Home" })).getByRole(
          "button",
          { name: "Move to…" },
        ),
      );
      expect(account.moveSidebarChannels).not.toHaveBeenCalled();
    } finally {
      network.mockRestore();
    }
  },
);

test("an uncertain category move reads the signed list without writing again", async () => {
  const { account, remote } = start();
  await draft();
  await create("Teams");
  fireEvent.click(save());
  await screen.findByRole("region", { name: "Teams" });
  const pending = deferred();
  account.moveSidebarChannels.mockImplementation(async (team, id, ids) => {
    await pending.promise;
    moveInsideCatalog(remote, team, id, ids);
    throw new TypeError("Connection lost", { cause: "network" });
  });
  account.refreshTeamSidebar.mockRejectedValueOnce(
    new TypeError("Read failed", { cause: "network" }),
  );
  const first = (await openMove("Home")).getByRole("button", { name: "Teams" });
  fireEvent.click(first);
  const whileSending = (await openMove("Home")).getByRole("button", {
    name: "Teams",
  });
  expect(whileSending.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(whileSending);
  expect(account.moveSidebarChannels).toHaveBeenCalledOnce();
  await act(async () => pending.release());
  await screen.findAllByText(
    "Could not confirm the move. Check the category list.",
  );
  const check = moveMenu().getByRole("button", { name: "Check the list" });
  check.focus();
  await userEvent.setup().keyboard("{Enter}");
  expect(
    await within(screen.getByRole("region", { name: "Teams" })).findByRole(
      "button",
      {
        name: "Home",
      },
    ),
  ).toBeTruthy();
  expect(screen.queryByRole("dialog", { name: "Move to…" })).toBeNull();
  expect(document.activeElement).toBe(
    within(screen.getByRole("region", { name: "Teams" })).getByRole("button", {
      name: "Actions for Home",
    }),
  );
  expect(account.moveSidebarChannels).toHaveBeenCalledOnce();
});

test.each([
  ["another client deleted Teams", true],
  ["another client moved Home out of Teams", false],
] as const)(
  "acknowledged Teams move releases subsequent actions when %s",
  async (_reason, deleted) => {
    const { account, remote, local } = start();
    await draft();
    await create("Teams");
    fireEvent.click(save());
    await screen.findByRole("region", { name: "Teams" });
    account.refreshTeamSidebar.mockClear();
    const teamsID = remote
      .get(winter)
      ?.find((row) => row.displayName === "Teams")?.id;
    expect(teamsID).toBeTruthy();
    account.moveSidebarChannels.mockImplementationOnce(
      async (team, id, ids) => {
        moveInsideCatalog(remote, team, id, ids);
        // The server confirms the move, then another signed client changes it before
        // the first authoritative GET can begin. The move Promise resolves (ACK).
        expect(remote.get(team)?.[0].channelIds).toEqual([home]);
        if (deleted)
          remote.set(
            team,
            remote.get(team)?.filter((row) => row.id !== id) ?? [],
          );
        else moveInsideCatalog(remote, team, studio, ids);
      },
    );
    fireEvent.click(
      (await openMove("Home")).getByRole("button", { name: "Teams" }),
    );

    await screen.findAllByText("The category list changed after the move.");
    expect(local.get(winter)).toEqual(remote.get(winter));
    expect(account.refreshTeamSidebar).toHaveBeenCalledOnce();
    if (deleted)
      expect(screen.queryByRole("region", { name: "Teams" })).toBeNull();
    else
      expect(
        within(screen.getByRole("region", { name: "Teams" })).queryByRole(
          "button",
          { name: "Home" },
        ),
      ).toBeNull();
    expect(
      within(
        screen.getByRole("region", { name: deleted ? "Channels" : "Studio" }),
      ).getByRole("button", { name: "Home" }),
    ).toBeTruthy();
    const choices = await openMove("Home");
    expect(
      choices
        .getByRole("button", { name: "Favorites" })
        .getAttribute("aria-disabled"),
    ).toBeNull();
    expect(account.moveSidebarChannels).toHaveBeenCalledOnce();
  },
);

test("a superseded catalog refresh cannot settle or publish the acknowledged move", async () => {
  const { account, remote } = start();
  await draft();
  await create("Teams");
  fireEvent.click(save());
  const teams = await screen.findByRole("region", { name: "Teams" });
  account.moveSidebarChannels.mockImplementationOnce(async (team, id, ids) =>
    moveInsideCatalog(remote, team, id, ids),
  );
  account.refreshTeamSidebar.mockResolvedValueOnce(false);
  account.readTeamSidebar.mockClear();
  fireEvent.click(
    (await openMove("Home")).getByRole("button", { name: "Teams" }),
  );
  await screen.findAllByText(
    "Could not confirm the move. Check the category list.",
  );
  expect(account.readTeamSidebar).not.toHaveBeenCalled();
  expect(within(teams).queryByRole("button", { name: "Home" })).toBeNull();
  fireEvent.click(
    (await openMove("Home")).getByRole("button", { name: "Check the list" }),
  );
  await within(teams).findByRole("button", { name: "Home" });
  expect(account.moveSidebarChannels).toHaveBeenCalledOnce();
});

test("fresh partial placement releases only placed rows and accepts a new deliberate move", async () => {
  const { account, remote } = start({ group: true });
  await draft();
  await create("Teams");
  fireEvent.click(save());
  const teams = await screen.findByRole("region", { name: "Teams" });
  const designRow = within(
    screen.getByRole("region", { name: "Direct messages" }),
  ).getByRole("button", { name: "Design" });
  fireEvent.keyDown(designRow, { key: "Enter", ctrlKey: true, metaKey: true });
  const teamsID = remote
    .get(winter)
    ?.find((row) => row.displayName === "Teams")?.id;
  account.moveSidebarChannels
    .mockImplementationOnce(async (team, id, ids) => {
      moveInsideCatalog(remote, team, id, ids);
      // Another client moves just one of the selected rows before readback.
      moveInsideCatalog(remote, team, studio, [design]);
    })
    .mockImplementation(async (team, id, ids) =>
      moveInsideCatalog(remote, team, id, ids),
    );
  fireEvent.click(
    (await openMove("Home")).getByRole("button", { name: "Teams" }),
  );
  await screen.findAllByText(
    "“Teams” now contains 1 of 2 selected conversations.",
  );
  expect(
    within(teams)
      .getByRole("button", { name: "Home" })
      .hasAttribute("aria-pressed"),
  ).toBe(false);
  expect(within(teams).queryByRole("button", { name: "Design" })).toBeNull();
  const remaining = within(
    screen.getByRole("region", { name: "Studio" }),
  ).getByRole("button", { name: "Design" });
  expect(remaining.getAttribute("aria-pressed")).toBe("true");
  expect(account.moveSidebarChannels).toHaveBeenCalledExactlyOnceWith(
    winter,
    teamsID,
    [home, design],
    "menu",
    expect.any(AbortSignal),
  );
  const next = await openMove("Design");
  fireEvent.click(next.getByRole("button", { name: "Teams" }));
  await within(teams).findByRole("button", { name: "Design" });
  expect(account.moveSidebarChannels).toHaveBeenCalledTimes(2);
  expect(account.moveSidebarChannels).toHaveBeenLastCalledWith(
    winter,
    teamsID,
    [design],
    "menu",
    expect.any(AbortSignal),
  );
  expect(remote.get(winter)?.[0].channelIds).toEqual([design, home]);
});

test("the post-ACK move check waits for an older catalog read and starts its own read", async () => {
  const { account, remote, local } = start();
  await draft();
  await create("Teams");
  fireEvent.click(save());
  const teams = await screen.findByRole("region", { name: "Teams" });
  const earlier = deferred();
  const entered = deferred();
  account.refreshTeamSidebar
    .mockClear()
    .mockImplementationOnce(async (team) => {
      const beforeMove = remote.get(team) ?? [];
      entered.release();
      await earlier.promise;
      local.set(team, beforeMove);
      return true;
    });
  await create("Projects");
  fireEvent.click(save());
  await entered.promise;
  fireEvent.click(editor().getByText("Close", { exact: true }));

  account.moveSidebarChannels.mockImplementationOnce(
    async (team, target, ids) => moveInsideCatalog(remote, team, target, ids),
  );
  fireEvent.click(
    (await openMove("Home")).getByRole("button", { name: "Teams" }),
  );
  expect(account.moveSidebarChannels).toHaveBeenCalledOnce();
  expect(account.refreshTeamSidebar).toHaveBeenCalledOnce();
  expect(within(teams).queryByRole("button", { name: "Home" })).toBeNull();
  await act(async () => earlier.release());
  await within(teams).findByRole("button", { name: "Home" });
  expect(await screen.findByRole("region", { name: "Projects" })).toBeTruthy();
  expect(account.refreshTeamSidebar.mock.calls.map(([team]) => team)).toEqual([
    winter,
    winter,
  ]);
  expect(account.moveSidebarChannels).toHaveBeenCalledOnce();
});

test.each(["write", "read"])(
  "a failing %s from the previous team cannot reopen its uncertain move",
  async (stage) => {
    const { account, remote } = start();
    await draft();
    await create("Teams");
    fireEvent.click(save());
    await screen.findByRole("region", { name: "Teams" });
    const held = deferred();
    const entered = deferred();
    let signal: AbortSignal | undefined;
    async function fail() {
      entered.release();
      await held.promise;
      throw new TypeError("Late network failure", { cause: "network" });
    }
    account.moveSidebarChannels.mockImplementationOnce(
      async (team, category, ids, _placement, active) => {
        moveInsideCatalog(remote, team, category, ids);
        if (stage === "write") {
          signal = active;
          await fail();
        }
      },
    );
    if (stage === "read")
      account.refreshTeamSidebar.mockImplementationOnce(
        async (_team, active) => {
          signal = active;
          return fail();
        },
      );
    fireEvent.click(
      (await openMove("Home")).getByRole("button", { name: "Teams" }),
    );
    await entered.promise;
    fireEvent.click(screen.getByRole("button", { name: "Team menu, Winter" }));
    fireEvent.click(screen.getByRole("button", { name: "Teams and servers" }));
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Summer",
      }),
    );
    await screen.findByRole("heading", { name: "Other", level: 1 });
    expect(signal?.aborted).toBe(true);
    const reads = account.refreshTeamSidebar.mock.calls.length;
    await act(async () => held.release());
    expect(account.refreshTeamSidebar).toHaveBeenCalledTimes(reads);
    expect(account.moveSidebarChannels).toHaveBeenCalledOnce();
    expect(screen.queryByText(/Could not confirm the move/)).toBeNull();
    expect(screen.queryByRole("region", { name: "Teams" })).toBeNull();
  },
);

test("the direct message menu saves the account limit, and custom sorting follows the confirmed team catalog", async () => {
  const { account, remote, resize } = start({ group: true });
  const updateCategory = vi.fn(
    async (
      _team: string,
      id: string,
      change: { field: "sorting"; value: string },
    ) => {
      const row = remote.get(winter)?.find((item) => item.id === id);
      if (!row) throw Error("Unknown category");
      Object.assign(row, { [change.field]: change.value });
    },
  );
  const updateLimit = vi.fn(
    async (setting: { kind: "conversationLimit"; value: number }) => {
      const state = await account.readWorkspaceSettings();
      account.readWorkspaceSettings.mockResolvedValue({
        ...state,
        preferences: { ...state.preferences, limit: setting.value },
      });
    },
  );
  Object.assign(account, {
    updateSidebarCategory: updateCategory,
    updateSidebarDisplaySetting: updateLimit,
  });
  await draft();
  expect(screen.queryByRole("button", { name: /^Drafts/ })).toBeNull();
  const opener = await screen.findByRole("button", {
    name: "Direct message actions",
  });
  const dialog = () => within(screen.getByRole("dialog"));
  fireEvent.click(opener);
  expect(
    dialog()
      .getAllByRole("button")
      .map((item) => item.textContent)
      .filter(Boolean),
  ).toEqual(["Sort byMost recent activity", "Show40", "Write a message"]);
  fireEvent.click(dialog().getByRole("button", { name: /^Show/ }));
  expect(
    dialog().getByRole("button", { name: "40" }).getAttribute("aria-current"),
  ).toBe("true");
  fireEvent.click(dialog().getByRole("button", { name: "40" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(updateLimit).toHaveBeenCalledExactlyOnceWith(
    { kind: "conversationLimit", value: 40 },
    expect.any(AbortSignal),
  );
  updateLimit.mockClear();
  resize(390);
  const nav = screen.queryByRole("button", { name: "Channels" });
  if (nav) fireEvent.click(nav);
  fireEvent.click(
    await screen.findByRole("button", { name: "Direct message actions" }),
  );
  expect(dialog().getByRole("button", { name: /Show.*40/ })).toBeTruthy();
  fireEvent.click(dialog().getByRole("button", { name: "Close" }));
  resize(1180);
  fireEvent.click(
    await screen.findByRole("button", { name: "Direct message actions" }),
  );
  fireEvent.click(dialog().getByRole("button", { name: /^Show/ }));
  fireEvent.click(dialog().getByRole("button", { name: "10" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(updateLimit).toHaveBeenCalledExactlyOnceWith(
    { kind: "conversationLimit", value: 10 },
    expect.any(AbortSignal),
  );
  fireEvent.click(opener);
  expect(dialog().getByRole("button", { name: /Show.*10/ })).toBeTruthy();
  fireEvent.click(dialog().getByRole("button", { name: /^Sort by/ }));
  expect(dialog().queryByRole("button", { name: "Manually" })).toBeNull();
  fireEvent.click(dialog().getByRole("button", { name: "Close" }));
  fireEvent.click(
    (await menu("Studio")).getByRole("button", { name: /^Sort by/ }),
  );
  fireEvent.click(
    dialog().getByRole("button", { name: "Most recent activity" }),
  );
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(updateCategory).toHaveBeenCalledExactlyOnceWith(
    winter,
    studio,
    { field: "sorting", value: "recent" },
    expect.any(AbortSignal),
  );
  expect(
    (await menu("Studio")).getByRole("button", {
      name: /Sort by.*Most recent activity/,
    }),
  ).toBeTruthy();
});

test("adjacent row actions wait for a confirmed write to finish reading the sidebar", async () => {
  const { account } = start({ unreadHome: true });
  const mark = vi.fn().mockResolvedValue(undefined);
  Object.assign(account, { markChannelsRead: mark });
  await draft();
  const actions = await menu("Home");
  const move = actions.getByRole<HTMLButtonElement>("button", {
    name: "Move to…",
  });
  const held = deferred();
  account.refreshTeamSidebar.mockClear().mockImplementationOnce(async () => {
    await held.promise;
    return true;
  });
  fireEvent.click(actions.getByRole("button", { name: "Mark as read" }));
  await waitFor(() =>
    expect(account.refreshTeamSidebar).toHaveBeenCalledOnce(),
  );
  expect(mark).toHaveBeenCalledExactlyOnceWith([home], expect.any(AbortSignal));
  expect(move.matches(":disabled")).toBe(true);
  await userEvent.click(move);
  expect(screen.queryByRole("dialog", { name: "Move to…" })).toBeNull();
  expect(account.refreshTeamSidebar.mock.calls[0][1].aborted).toBe(false);
  held.release();
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test("marking a whole category read requests confirmation and muting a row addresses only that channel", async () => {
  const { account } = start({ unreadHome: true });
  const read = vi.fn().mockResolvedValue({});
  const mute = vi.fn().mockResolvedValue(undefined);
  Object.assign(account, {
    markChannelsRead: read,
    updateChannelNotifications: mute,
  });
  await draft();
  fireEvent.click(
    (await menu("Studio")).getByRole("button", { name: "Mark all as read" }),
  );
  expect(read).not.toHaveBeenCalled();
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: "Mark all as read",
    }),
  );
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(read).toHaveBeenCalledExactlyOnceWith([home], expect.any(AbortSignal));
  fireEvent.click((await menu("Home")).getByRole("button", { name: "Mute" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(mute).toHaveBeenCalledExactlyOnceWith(
    home,
    { markUnread: "mention" },
    expect.any(AbortSignal),
  );
});

test("retrying the list after marking a category read preserves later unreads", async () => {
  const { account } = start({ unreadHome: true });
  const read = vi.fn().mockResolvedValue(undefined);
  Object.assign(account, { markChannelsRead: read });
  await draft();
  fireEvent.click(
    (await menu("Studio")).getByRole("button", { name: "Mark all as read" }),
  );
  account.refreshTeamSidebar.mockClear().mockResolvedValueOnce(false);
  const dialog = () => within(screen.getByRole("dialog"));
  fireEvent.click(dialog().getByRole("button", { name: "Mark all as read" }));
  await screen.findByText("Could not read the list. Try checking again.");
  expect(
    dialog().queryByRole("button", { name: "Mark all as read" }),
  ).toBeNull();
  fireEvent.click(dialog().getByRole("button", { name: "Check the list" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(read).toHaveBeenCalledExactlyOnceWith([home], expect.any(AbortSignal));
  expect(account.refreshTeamSidebar).toHaveBeenCalledTimes(2);
});

test("a newer membership closes the confirmed leave and refreshes the list without leaving again", async () => {
  const { account } = start();
  account.changeOwnMembership.mockResolvedValue({ kind: "applied" });
  Object.assign(account, {
    readOwnChannelMembership: vi.fn().mockResolvedValue("member"),
  });
  await draft();
  fireEvent.click(
    (await menu("Design")).getByRole("button", { name: "Leave channel" }),
  );
  account.refreshTeamSidebar.mockClear().mockResolvedValueOnce(false);
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: "Leave channel",
    }),
  );
  await screen.findByText("Could not read the list. Try checking again.");
  expect(
    within(screen.getByRole("dialog")).queryByRole("button", {
      name: "Leave channel",
    }),
  ).toBeNull();
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: "Check the list",
    }),
  );
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(account.changeOwnMembership).toHaveBeenCalledTimes(1);
  expect(account.refreshTeamSidebar).toHaveBeenCalledTimes(2);
});

test("rename rejects the localized heading of a built-in category", async () => {
  const { account } = start();
  const update = vi.fn();
  Object.assign(account, { updateSidebarCategory: update });
  await draft();
  fireEvent.click(
    (await menu("Studio")).getByRole("button", { name: "Rename" }),
  );
  const form = within(screen.getByRole("dialog"));
  fireEvent.change(form.getByRole("textbox"), {
    target: { value: "favorites" },
  });
  expect(form.getByRole("alert").textContent).toBe("Enter a unique name.");
  expect(
    form.getByRole<HTMLButtonElement>("button", { name: "Done" }).disabled,
  ).toBe(true);
  expect(update).not.toHaveBeenCalled();
});

test("a channel leave retries a confirmed local receipt without repeating the server write", async () => {
  const { account } = start();
  const local = {
    kind: "localPending" as const,
    release: vi.fn().mockResolvedValue(undefined),
    retryLocal: vi.fn().mockResolvedValue({ kind: "applied" }),
  };
  const membership = vi.fn().mockResolvedValue("absent");
  Object.assign(account, { readOwnChannelMembership: membership });
  account.changeOwnMembership.mockResolvedValue(local);
  await draft();
  fireEvent.click(
    (await menu("Design")).getByRole("button", { name: "Leave channel" }),
  );
  expect(account.changeOwnMembership).not.toHaveBeenCalled();
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: "Leave channel",
    }),
  );
  const check = await within(screen.getByRole("dialog")).findByRole("button", {
    name: "Check the list",
  });
  fireEvent.click(check);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(account.changeOwnMembership).toHaveBeenCalledExactlyOnceWith(
    { kind: "channel", id: design, teamId: winter },
    "leave",
    expect.any(AbortSignal),
  );
  expect(local.retryLocal).toHaveBeenCalledOnce();
  expect(local.release).toHaveBeenCalledOnce();
  expect(membership).toHaveBeenCalledExactlyOnceWith(
    winter,
    design,
    expect.any(AbortSignal),
  );
});

test("a personal category cannot mark a managed category's unread row as read", async () => {
  start({
    unreadHome: true,
    extra: [category("managed", "Managed", [home], "managed")],
  });
  await draft();
  expect(
    within(screen.getByRole("region", { name: "Managed" })).getByRole(
      "button",
      { name: /^Home/ },
    ),
  ).toBeTruthy();
  expect(
    (await menu("Studio")).getByRole<HTMLButtonElement>("button", {
      name: "Mark all as read",
    }).disabled,
  ).toBe(true);
});

test.each([root.id, null])(
  "mark unread addresses only the signed latest post (%s)",
  async (postId) => {
    const { account } = start();
    const mark = vi.fn().mockResolvedValue(undefined);
    const latest = vi.fn().mockResolvedValue(postId);
    Object.assign(account, {
      markPostUnread: mark,
      readLatestChannelPostId: latest,
    });
    await draft();
    const action = (await menu("Design")).getByRole("button", {
      name: "Mark as unread",
    });
    account.readChannelWindow.mockResolvedValue({
      posts: [root],
      older: { kind: "end" },
      newer: { kind: "end" },
      firstInaccessiblePostTime: 1,
    });
    account.readChannelWindow.mockClear();
    fireEvent.click(action);
    await waitFor(() =>
      expect(latest).toHaveBeenCalledExactlyOnceWith(
        design,
        expect.any(Boolean),
        expect.any(AbortSignal),
      ),
    );
    if (postId)
      await waitFor(() =>
        expect(mark).toHaveBeenCalledExactlyOnceWith(
          design,
          postId,
          expect.any(AbortSignal),
        ),
      );
    else {
      await within(screen.getByRole("dialog")).findByRole("alert");
      expect(mark).not.toHaveBeenCalled();
    }
    expect(account.readChannelWindow).not.toHaveBeenCalled();
  },
);
