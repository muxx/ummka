import { expect, test, vi } from "vitest";
import { Configuration } from "../../vendor/mattermost/index.js";
import {
  readChannelMemberCandidates,
  readChannelMemberDirectory,
  readThreadMemberIds,
} from "./channel-member-directory.ts";

const channel = "c".repeat(26);
const id = (n: number) => String(n).padStart(26, "u");
function config(profiles: unknown, members: unknown) {
  const fetchApi = vi.fn<typeof fetch>(async (url, init) => {
    if (new URL(String(url)).pathname.endsWith(`/channels/${channel}`)) {
      return Response.json({
        id: channel,
        team_id: id(4),
        type: "P",
        delete_at: 0,
        group_constrained: true,
      });
    }
    return Response.json(
      init?.method === "POST" && String(url).endsWith("/members/ids")
        ? members
        : profiles,
    );
  });
  return {
    api: new Configuration({
      basePath: "https://fixture.test/api-base",
      fetchApi,
    }),
    fetchApi,
  };
}
const profile = (n: number) => ({ id: id(n), username: "person" + n });
const membership = (n: number) => ({
  channel_id: channel,
  user_id: id(n),
  roles: "channel_user",
  scheme_admin: n === 2,
});
async function withoutArrayAt<T>(operation: () => Promise<T>) {
  const descriptor = Object.getOwnPropertyDescriptor(Array.prototype, "at");
  Reflect.deleteProperty(Array.prototype, "at");
  try {
    return await operation();
  } finally {
    if (descriptor) Object.defineProperty(Array.prototype, "at", descriptor);
  }
}

test("uses server order and confirmed channel membership, paging from the original page length", async () => {
  const all = Array.from({ length: 100 }, (_, i) => profile(i));
  const { api, fetchApi } = config(all, [membership(2), membership(0)]);
  const result = await withoutArrayAt(() =>
    readChannelMemberDirectory(api, channel, { kind: "page", page: 4 }),
  );
  expect(result.nextPage).toBe(5);
  expect(result.members.map((m) => [m.profile.id, m.schemeAdmin])).toEqual([
    [id(0), false],
    [id(2), true],
  ]);
  const url = new URL(String(fetchApi.mock.calls[0][0]));
  expect(Object.fromEntries(url.searchParams)).toEqual({
    page: "4",
    per_page: "100",
    in_channel: channel,
    sort: "admin",
  });
  expect(JSON.parse(String(fetchApi.mock.calls[1][1]?.body))).toEqual(
    all.map((p) => p.id),
  );
});
test("empty search is channel-scoped and does not read memberships", async () => {
  const { api, fetchApi } = config([], []);
  expect(
    await readChannelMemberDirectory(api, channel, {
      kind: "search",
      term: "  bird  ",
    }),
  ).toEqual({ members: [], nextPage: null });
  expect(fetchApi).toHaveBeenCalledOnce();
  expect(JSON.parse(String(fetchApi.mock.calls[0][1]?.body))).toEqual({
    in_channel_id: channel,
    term: "bird",
  });
});

test("keeps signed federated membership even when the profile has no remote alias", async () => {
  const { api } = config(
    [{ ...profile(1), remote_id: id(2) }],
    [membership(1)],
  );
  const { members } = await readChannelMemberDirectory(api, channel, {
    kind: "page",
    page: 0,
  });
  expect(members[0]).toMatchObject({
    isRemote: true,
    profile: { remoteUsername: "" },
  });
});
test.each([
  [membership(1), membership(1)],
  [membership(99)],
  [{ ...membership(1), channel_id: "d".repeat(26) }],
])("rejects malformed membership batches", async (...members) => {
  const { api } = config([profile(1)], members);
  await expect(
    readChannelMemberDirectory(api, channel, { kind: "page", page: 0 }),
  ).rejects.toThrow("Invalid Mattermost channel member");
});
test("propagates a cancelled read before fetching memberships", async () => {
  const abort = new AbortController();
  const fetchApi = vi.fn<typeof fetch>(async () => {
    abort.abort();
    return Response.json([profile(1)]);
  });
  const api = new Configuration({ basePath: "https://fixture.test", fetchApi });
  await expect(
    readChannelMemberDirectory(
      api,
      channel,
      { kind: "page", page: 0 },
      abort.signal,
    ),
  ).rejects.toHaveProperty("name", "AbortError");
  expect(fetchApi).toHaveBeenCalledOnce();
});

test("filters profiles without active status and applies the exact channel's group constraint", async () => {
  const active = Array.from({ length: 97 }, (_, i) => ({
    ...profile(i),
    delete_at: 0,
  }));
  const full = [
    ...active,
    { ...profile(97), delete_at: 1 },
    { ...profile(98), delete_at: null },
    profile(99),
  ];
  const { api, fetchApi } = config(full, []);
  const team = id(4);
  const result = await withoutArrayAt(() =>
    readChannelMemberCandidates(api, team, channel, { kind: "page", page: 0 }),
  );
  expect(result.profiles.map(({ id }) => id)).toEqual(
    active.map(({ id }) => id),
  );
  expect(result.nextPage).toBe(1);
  expect(result.nextCursor).toBe(id(99));
  fetchApi
    .mockResolvedValueOnce(
      Response.json({
        id: channel,
        team_id: team,
        type: "P",
        delete_at: 0,
        group_constrained: true,
      }),
    )
    .mockResolvedValueOnce(Response.json([{ ...profile(101), delete_at: 0 }]));
  const continuation = await readChannelMemberCandidates(api, team, channel, {
    kind: "page",
    page: 1,
    cursor: result.nextCursor,
  });
  expect(continuation.profiles.map(({ id }) => id)).toEqual([id(101)]);
  expect(continuation.nextPage).toBeNull();
  const url = new URL(String(fetchApi.mock.calls[3][0]));
  expect(Object.fromEntries(url.searchParams)).toEqual({
    page: "1",
    per_page: "100",
    in_team: team,
    not_in_channel: channel,
    group_constrained: "true",
    active: "true",
    cursor_id: id(99),
  });
  const search = await readChannelMemberCandidates(api, team, channel, {
    kind: "search",
    term: " person ",
  });
  expect(search.profiles.map(({ id }) => id)).toEqual(
    active.map(({ id }) => id),
  );
  expect(search.nextPage).toBeNull();
  expect(search.nextCursor).toBeUndefined();
  expect(JSON.parse(String(fetchApi.mock.calls[5][1]?.body))).toEqual({
    team_id: team,
    not_in_channel_id: channel,
    group_constrained: true,
    allow_inactive: false,
    term: "person",
  });
});

test("candidate scope and continuation use the original page while selection changes", async () => {
  const selection = { kind: "page" as const, page: 0 };
  const { api, fetchApi } = config(
    Array.from({ length: 100 }, (_, i) => profile(i)),
    [],
  );
  fetchApi.mockImplementationOnce(async () => {
    selection.page = 1;
    return Response.json({
      id: channel,
      team_id: id(4),
      type: "O",
      delete_at: 0,
    });
  });
  const result = await readChannelMemberCandidates(
    api,
    id(4),
    channel,
    selection,
  );
  const url = new URL(String(fetchApi.mock.calls[1][0]));
  expect(url.searchParams.get("page")).toBe("0");
  expect(result.nextPage).toBe(1);
});

test("rejects a stale team ID before browsing or searching candidates", async () => {
  const { api, fetchApi } = config([], []);
  for (const query of [
    { kind: "page", page: 0 },
    { kind: "search", term: "person" },
  ] as const) {
    await expect(
      readChannelMemberCandidates(api, id(5), channel, query),
    ).rejects.toThrow("candidate scope does not match");
  }
  expect(
    fetchApi.mock.calls.map(([url]) => new URL(String(url)).pathname),
  ).toEqual([
    `/api-base/api/v4/channels/${channel}`,
    `/api-base/api/v4/channels/${channel}`,
  ]);
});

test.each([
  { kind: "page", page: 0 },
  { kind: "search", term: "person" },
] as const)("omits deactivated channel members for $kind", async (query) => {
  const { api } = config(
    [{ ...profile(1), delete_at: 13 }, profile(2)],
    [membership(1), membership(2)],
  );
  expect(
    (await readChannelMemberDirectory(api, channel, query)).members.map(
      (m) => m.profile.id,
    ),
  ).toEqual([id(2)]);
});

test("checks thread authors in bounded batches and only accepts confirmed members", async () => {
  const { api, fetchApi } = config([], []);
  fetchApi
    .mockResolvedValueOnce(Response.json([membership(1)]))
    .mockResolvedValueOnce(Response.json([membership(101)]));
  const ids = Array.from({ length: 101 }, (_, i) => id(i + 1));
  const signal = new AbortController().signal;
  expect(await readThreadMemberIds(api, channel, ids, signal)).toEqual(
    new Set([id(1), id(101)]),
  );
  expect(
    fetchApi.mock.calls.map(([, init]) => JSON.parse(String(init?.body))),
  ).toEqual([ids.slice(0, 100), ids.slice(100)]);
  const invalid = config([], [membership(3)]);
  await expect(
    readThreadMemberIds(invalid.api, channel, [id(2)], signal),
  ).rejects.toThrow("Invalid Mattermost channel member");
});
