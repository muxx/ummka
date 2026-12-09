import { expect, test, vi } from "vitest";
import { Configuration } from "../../vendor/mattermost/index.js";
import { readTeamMemberDirectory } from "./team-member-directory.ts";

const teamId = "t".repeat(26);
const id = (n: number) => String(n).padStart(26, "u");
const profile = (n: number) => ({ id: id(n), username: `person${n}` });
const member = (n: number) => ({
  team_id: teamId,
  user_id: id(n),
  delete_at: 0,
  roles: n === 2 ? "team_user team_admin" : "team_user",
  explicit_roles: "",
  scheme_admin: n === 2,
  scheme_guest: false,
  scheme_user: true,
});
const hiddenMember = {
  ...member(1),
  delete_at: -1,
  roles: "",
  scheme_user: false,
};

function configuration(profiles: unknown, members: unknown) {
  const fetchApi = vi.fn<typeof fetch>(async (url) =>
    Response.json(String(url).endsWith("/members/ids") ? members : profiles),
  );
  return {
    api: new Configuration({
      basePath: "https://fixture.test/prefix",
      fetchApi,
    }),
    fetchApi,
  };
}

test("pages by the original profile count and keeps profile order after joining memberships", async () => {
  const profiles = Array.from({ length: 100 }, (_, n) => profile(n));
  const { api, fetchApi } = configuration(profiles, [member(2), member(0)]);
  const result = await readTeamMemberDirectory(api, teamId, {
    kind: "page",
    page: 3,
  });
  expect(result.nextPage).toBe(4);
  expect(result.members.map(({ profile, role }) => [profile.id, role])).toEqual(
    [
      [id(0), { kind: "known", schemeAdmin: false, schemeGuest: false }],
      [id(2), { kind: "known", schemeAdmin: true, schemeGuest: false }],
    ],
  );
  const url = new URL(String(fetchApi.mock.calls[0]?.[0]));
  expect(url.pathname).toBe("/prefix/api/v4/users");
  expect(Object.fromEntries(url.searchParams)).toEqual({
    page: "3",
    per_page: "100",
    in_team: teamId,
    active: "true",
  });
  const [address, init] = fetchApi.mock.calls[1];
  expect(String(address)).toBe(
    `https://fixture.test/prefix/api/v4/teams/${teamId}/members/ids`,
  );
  expect(JSON.parse(String(init?.body))).toEqual(profiles.map(({ id }) => id));
});

test("team search retains redacted roles and omits unavailable members", async () => {
  const { api, fetchApi } = configuration(
    [
      profile(1),
      profile(2),
      profile(3),
      profile(4),
      { ...profile(5), delete_at: 1 },
    ],
    [hiddenMember, member(2), { ...member(4), delete_at: 1 }, member(5)],
  );
  const result = await readTeamMemberDirectory(api, teamId, {
    kind: "search",
    term: " person ",
  });
  expect(result.nextPage).toBeNull();
  expect(result.members.map(({ profile, role }) => [profile.id, role])).toEqual(
    [
      [id(1), { kind: "hidden" }],
      [id(2), { kind: "known", schemeAdmin: true, schemeGuest: false }],
    ],
  );
  expect(JSON.parse(String(fetchApi.mock.calls[0]?.[1]?.body))).toEqual({
    term: "person",
    team_id: teamId,
    allow_inactive: false,
  });
});

test("keeps the system administrator flag separate from the team role", async () => {
  const { api } = configuration(
    [profile(0), { ...profile(1), roles: "system_user system_admin" }],
    [member(0), member(1)],
  );
  const { members } = await readTeamMemberDirectory(api, teamId, {
    kind: "page",
    page: 0,
  });
  expect(members.map(({ systemAdmin, role }) => [systemAdmin, role])).toEqual([
    [undefined, { kind: "known", schemeAdmin: false, schemeGuest: false }],
    [true, { kind: "known", schemeAdmin: false, schemeGuest: false }],
  ]);
});

test("an empty profile page never issues an empty batch", async () => {
  const { api, fetchApi } = configuration([], []);
  await expect(
    readTeamMemberDirectory(api, teamId, { kind: "page", page: 0 }),
  ).resolves.toEqual({ members: [], nextPage: null });
  expect(fetchApi).toHaveBeenCalledOnce();
});

test.each([
  { members: [member(1), member(1)], problem: "member address" },
  { members: [member(99)], problem: "member address" },
  {
    members: [{ ...member(1), team_id: "o".repeat(26) }],
    problem: "member address",
  },
  {
    members: [{ ...member(1), scheme_admin: undefined }],
    problem: "membership fields",
  },
  {
    members: [{ ...hiddenMember, scheme_admin: true }],
    problem: "hidden Mattermost team membership",
  },
])(
  "rejects a malformed batch with invalid $problem",
  async ({ members, problem }) => {
    const { api } = configuration([profile(1)], members);
    await expect(
      readTeamMemberDirectory(api, teamId, { kind: "page", page: 0 }),
    ).rejects.toThrow(problem);
  },
);

test("cancellation between requests prevents the member batch", async () => {
  const abort = new AbortController();
  const fetchApi = vi.fn<typeof fetch>(async () => {
    abort.abort();
    return Response.json([profile(1)]);
  });
  const api = new Configuration({ basePath: "https://fixture.test", fetchApi });
  await expect(
    readTeamMemberDirectory(
      api,
      teamId,
      { kind: "page", page: 0 },
      abort.signal,
    ),
  ).rejects.toHaveProperty("name", "AbortError");
  expect(fetchApi).toHaveBeenCalledOnce();
});
