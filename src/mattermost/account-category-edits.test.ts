// @vitest-environment node
import { expect, test, vi } from "vitest";
import { Configuration, ResponseError } from "../../vendor/mattermost/index.js";
import { accountSidebarCategories } from "./account-sidebar-categories.ts";

const userId = "u".repeat(26);
const teamId = "t".repeat(26);
const otherTeam = "o".repeat(26);
const custom = "k".repeat(26);
const favorites = `favorites_${userId}_${teamId}`;
const channels = `channels_${userId}_${teamId}`;
const direct = `direct_messages_${userId}_${teamId}`;
const regular = "c".repeat(26),
  dm = "d".repeat(26),
  hidden = "h".repeat(26),
  neighbor = "n".repeat(26);

function category(id: string, type: string, channel_ids: string[]) {
  return {
    id,
    type,
    channel_ids,
    user_id: userId,
    team_id: teamId,
    display_name: type,
    sort_order: 20,
    sorting: "",
    muted: false,
    collapsed: false,
  };
}
const fixture = [
  category(favorites, "favorites", [neighbor]),
  category(custom, "custom", [regular, hidden]),
  category(channels, "channels", []),
  category(direct, "direct_messages", [dm]),
];
const response = (categories = fixture) =>
  Response.json({
    order: categories.map((row) => row.id),
    categories: [...categories].reverse(),
  });
const url = `https://mm.test/base/api/v4/users/me/teams/${teamId}/channels/categories`;
function setup() {
  const fetchApi = vi.fn<typeof fetch>();
  const account = accountSidebarCategories(
    new Configuration({ basePath: "https://mm.test/base", fetchApi }),
    userId,
    async (run, signal) => {
      const active = signal ?? new AbortController().signal;
      active.throwIfAborted();
      const result = await run(active);
      active.throwIfAborted();
      return result;
    },
  );
  return { fetchApi, account };
}
const echo: typeof fetch = async (_url, init) =>
  Response.json(JSON.parse(String(init?.body)));

test("rechecks a rename against the custom names in the serialized signed read", async () => {
  const { fetchApi, account } = setup();
  fetchApi.mockResolvedValueOnce(
    response([
      ...fixture,
      {
        ...category("p".repeat(26), "custom", []),
        display_name: "Проекты Ёлки",
      },
    ]),
  );
  await expect(
    account.updateSidebarCategory(teamId, custom, {
      field: "displayName",
      value: "проекты елки",
    }),
  ).rejects.toThrow("name");
  expect(fetchApi.mock.calls.map(([, init]) => init?.method)).toEqual(["GET"]);
});

test("uses the complete server category for a one-field update", async () => {
  const { fetchApi, account } = setup();
  fetchApi.mockResolvedValueOnce(response()).mockImplementationOnce(echo);
  const result = await account.updateSidebarCategory(teamId, custom, {
    field: "collapsed",
    value: true,
  });
  expect(result.channelIds).toEqual([regular, hidden]);
  const [[read, get], [write, put]] = fetchApi.mock.calls;
  expect([String(read), get?.method, String(write), put?.method]).toEqual([
    url,
    "GET",
    `${url}/${custom}`,
    "PUT",
  ]);
  expect(JSON.parse(String(put?.body))).toEqual({
    ...fixture[1],
    collapsed: true,
  });
});

test("moves the selection as a block from two complete sources, after a retained neighbor", async () => {
  const { fetchApi, account } = setup();
  fetchApi.mockResolvedValueOnce(response()).mockImplementationOnce(echo);
  await account.moveSidebarChannels(teamId, favorites, [dm, regular], {
    after: neighbor,
  });
  const [write, put] = fetchApi.mock.calls[1];
  expect([String(write), put?.method]).toEqual([url, "PUT"]);
  expect(JSON.parse(String(put?.body))).toEqual([
    { ...fixture[1], channel_ids: [hidden] },
    { ...fixture[3], channel_ids: [] },
    { ...fixture[0], sorting: "manual", channel_ids: [neighbor, dm, regular] },
  ]);
});

test("menu and explicit sorting preserve their mode; a move within an automatic category does not write", async () => {
  const { fetchApi, account } = setup();
  fetchApi.mockResolvedValueOnce(response()).mockImplementationOnce(echo);
  await account.moveSidebarChannels(teamId, favorites, [regular], "menu");
  const menu = JSON.parse(String(fetchApi.mock.calls[1][1]?.body));
  expect(menu.at(-1)).toEqual({
    ...fixture[0],
    channel_ids: [regular, neighbor],
  });
  const alpha = fixture.map((row) => ({ ...row, sorting: "alpha" }));
  fetchApi.mockResolvedValueOnce(response(alpha)).mockImplementationOnce(echo);
  await account.moveSidebarChannels(teamId, favorites, [regular], {
    after: null,
  });
  expect(
    JSON.parse(String(fetchApi.mock.calls[3][1]?.body)).at(-1).sorting,
  ).toBe("alpha");
  fetchApi.mockResolvedValueOnce(response(alpha));
  await account.moveSidebarChannels(teamId, custom, [hidden], { after: null });
  expect(fetchApi).toHaveBeenCalledTimes(5);
});

test("returns complete category order and rejects a receipt from another reorder", async () => {
  const { fetchApi, account } = setup();
  fetchApi.mockResolvedValueOnce(response()).mockImplementationOnce(echo);
  const order = [favorites, channels, custom, direct];
  await expect(
    account.moveSidebarCategory(teamId, channels, favorites),
  ).resolves.toEqual(order);
  const [write, put] = fetchApi.mock.calls[1];
  expect([String(write), JSON.parse(String(put?.body))]).toEqual([
    `${url}/order`,
    order,
  ]);
  fetchApi
    .mockResolvedValueOnce(response())
    .mockResolvedValueOnce(Response.json(order));
  await expect(
    account.moveSidebarCategory(teamId, direct, null),
  ).rejects.toThrow("order");
});

test("refuses incompatible channel types, unsupported builtin settings, managed IDs and missing anchors", async () => {
  const { account, fetchApi } = setup();
  fetchApi.mockImplementation(async (input) =>
    String(input) === url
      ? response()
      : Response.json([
          { id: dm, type: "D", team_id: "" },
          { id: regular, type: "O", team_id: teamId },
        ]),
  );
  for (const request of [
    () => account.moveSidebarChannels(teamId, direct, [regular], "menu"),
    () => account.moveSidebarChannels(teamId, channels, [dm], "menu"),
    () => account.moveSidebarChannels(teamId, custom, [dm], { after: dm }),
    () => account.moveSidebarChannels(teamId, custom, [dm, dm], "menu"),
    () => account.moveSidebarChannels(teamId, custom, ["a".repeat(26)], "menu"),
    () =>
      account.updateSidebarCategory(teamId, favorites, {
        field: "displayName",
        value: "New",
      }),
    () =>
      account.updateSidebarCategory(teamId, direct, {
        field: "muted",
        value: true,
      }),
    () =>
      account.updateSidebarCategory(teamId, direct, {
        field: "sorting",
        value: "manual",
      }),
    () => account.moveSidebarCategory(teamId, favorites, "managed_Company"),
    () =>
      account.moveSidebarCategory(
        teamId,
        custom,
        `channels_${userId}_${otherTeam}`,
      ),
  ])
    await expect(request()).rejects.toThrow(TypeError);
  expect(fetchApi.mock.calls.map(([, init]) => init?.method)).not.toContain(
    "PUT",
  );
});

test("rejects imprecise ownership, duplicate membership and unsupported personal IDs before dispatch", async () => {
  for (const corrupt of [
    { team_id: otherTeam },
    { user_id: otherTeam },
    { channel_ids: [regular] },
    { type: "managed" },
    { id: "favorites_bad" },
  ]) {
    const { account, fetchApi } = setup();
    fetchApi.mockResolvedValueOnce(
      response(
        fixture.map((row, i) => (i === 0 ? { ...row, ...corrupt } : row)),
      ),
    );
    await expect(
      account.moveSidebarCategory(teamId, custom, null),
    ).rejects.toThrow(TypeError);
    expect(fetchApi).toHaveBeenCalledOnce();
  }
});

test("refuses partial HTTP responses even when the returned category looks complete", async () => {
  const { account, fetchApi } = setup();
  fetchApi.mockResolvedValueOnce(
    Response.json(
      { order: [custom], categories: [fixture[1]] },
      { status: 206 },
    ),
  );
  await expect(
    account.updateSidebarCategory(teamId, custom, {
      field: "muted",
      value: true,
    }),
  ).rejects.toThrow("Incomplete");
  expect(fetchApi).toHaveBeenCalledOnce();
});

test("reports ignored flags, missing moved channels, and incomplete or foreign write receipts without replay", async () => {
  const { account, fetchApi } = setup();
  for (const change of [
    { collapsed: false },
    { team_id: otherTeam },
    { id: hidden },
    { channel_ids: [dm, dm] },
  ]) {
    fetchApi
      .mockResolvedValueOnce(response())
      .mockResolvedValueOnce(
        Response.json({ ...fixture[1], collapsed: true, ...change }),
      );
    await expect(
      account.updateSidebarCategory(teamId, custom, {
        field: "collapsed",
        value: true,
      }),
    ).rejects.toThrow(TypeError);
  }
  for (const receipt of [
    [{ ...fixture[1], channel_ids: [hidden] }],
    [fixture[1], { ...fixture[0], channel_ids: [regular, neighbor] }],
    [
      { ...fixture[1], channel_ids: [] },
      { ...fixture[0], channel_ids: [regular, neighbor] },
    ],
    [{ ...fixture[1], channel_ids: [hidden] }, fixture[0]],
  ]) {
    fetchApi
      .mockResolvedValueOnce(response())
      .mockResolvedValueOnce(Response.json(receipt));
    await expect(
      account.moveSidebarChannels(teamId, favorites, [regular], "menu"),
    ).rejects.toThrow(TypeError);
  }
  fetchApi
    .mockResolvedValueOnce(response())
    .mockResolvedValueOnce(Response.json({}, { status: 403 }));
  await expect(
    account.moveSidebarCategory(teamId, direct, null),
  ).rejects.toBeInstanceOf(ResponseError);
  expect(fetchApi).toHaveBeenCalledTimes(18);
});

test("an update cannot confirm a lost hidden channel, including in computed direct messages", async () => {
  const { account, fetchApi } = setup();
  fetchApi
    .mockResolvedValueOnce(response())
    .mockResolvedValueOnce(
      Response.json({ ...fixture[1], collapsed: true, channel_ids: [regular] }),
    );
  await expect(
    account.updateSidebarCategory(teamId, custom, {
      field: "collapsed",
      value: true,
    }),
  ).rejects.toThrow(TypeError);

  // The server computes the order of DMs. It must retain the existing DM too.
  for (const keepExisting of [false, true]) {
    fetchApi
      .mockResolvedValueOnce(response())
      .mockResolvedValueOnce(
        Response.json([{ id: hidden, type: "D", team_id: "" }]),
      )
      .mockResolvedValueOnce(
        Response.json([
          { ...fixture[1], channel_ids: [regular] },
          {
            ...fixture[3],
            channel_ids: keepExisting ? [dm, hidden] : [hidden],
          },
        ]),
      );
    const move = account.moveSidebarChannels(teamId, direct, [hidden], "menu");
    if (keepExisting) await expect(move).resolves.toBeUndefined();
    else await expect(move).rejects.toThrow(TypeError);
  }
  expect(fetchApi).toHaveBeenCalledTimes(8);
});

test("serializes local writes with create/delete per team, rereads, permits other teams and recovers after failure", async () => {
  const { account, fetchApi } = setup();
  let finish!: (r: Response) => void;
  fetchApi.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const first = account.createCustomCategory(teamId, "New", []);
  const queued = account.updateSidebarCategory(teamId, custom, {
    field: "muted",
    value: true,
  });
  const stopped = new AbortController();
  const cancelled = account.removeCustomCategory(
    teamId,
    custom,
    stopped.signal,
  );
  stopped.abort();
  fetchApi.mockResolvedValueOnce(Response.json({ status: "OK" }));
  await account.removeCustomCategory(otherTeam, custom);
  expect(fetchApi.mock.calls.map(([, i]) => i?.method)).toEqual([
    "POST",
    "DELETE",
  ]);
  const newer = fixture.map((row) =>
    row.id === custom ? { ...row, collapsed: true } : row,
  );
  fetchApi.mockResolvedValueOnce(response(newer)).mockImplementationOnce(echo);
  finish(Response.json({}, { status: 403 }));
  await expect(first).rejects.toBeInstanceOf(ResponseError);
  await expect(queued).resolves.toMatchObject({ muted: true, collapsed: true });
  await expect(cancelled).rejects.toMatchObject({ name: "AbortError" });
  expect(fetchApi.mock.calls.map(([, i]) => i?.method)).toEqual([
    "POST",
    "DELETE",
    "GET",
    "PUT",
  ]);
});
