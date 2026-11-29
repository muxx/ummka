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
import "../empty-link-inbox.test-utils.ts";
import type { TeamSidebar } from "../mattermost/team-sidebar.ts";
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
  sorting: "manual",
  collapsed: false,
  muted: false,
});
function start({ width = 1180, manage = false, partial = false } = {}) {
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
        this.callback();
      }
      disconnect() {}
    },
  );
  const { account } = fixture();
  const first = category(studio, "Studio", [home]);
  const remote = new Map<string, Category[]>([[winter, [first]]]);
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
        categories: [
          favorite,
          ...custom,
          ...snapshot.data.categories.map((row) => ({
            ...row,
            channelIds: row.channelIds.filter((id) => !claimed.has(id)),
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
  return { account, remote, local };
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
  fireEvent.click(screen.getByRole("button", { name: "Switch team, Winter" }));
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
