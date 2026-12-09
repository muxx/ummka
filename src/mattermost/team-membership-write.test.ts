import { expect, test, vi } from "vitest";
import { Configuration, TeamsApi } from "../../vendor/mattermost/index.js";
import {
  changeTeamMember,
  readTeamMemberState,
} from "./team-membership-write.ts";

const address = { teamId: "t".repeat(26), userId: "p".repeat(26) };
const actor = "a".repeat(26);
const route = `https://fixture.test/team/api/v4/teams/${address.teamId}/members/${address.userId}`;
const row = {
  team_id: address.teamId,
  user_id: address.userId,
  delete_at: 0,
  roles: "team_user",
  explicit_roles: "",
  scheme_user: true,
  scheme_admin: false,
  scheme_guest: false,
};

function setup() {
  const fetchApi = vi.fn<typeof fetch>();
  const teams = new TeamsApi(
    new Configuration({
      basePath: "https://fixture.test/team",
      accessToken: "fixture",
      fetchApi,
    }),
  );
  return { teams, fetchApi };
}

test("sends the signed role change and removal to the selected team and member", async () => {
  const { teams, fetchApi } = setup();
  fetchApi.mockImplementation(async () => Response.json({ status: "OK" }));
  await expect(
    changeTeamMember(teams, actor, address, { kind: "role", admin: true }),
  ).resolves.toEqual({ kind: "applied" });
  await expect(
    changeTeamMember(teams, actor, address, { kind: "remove" }),
  ).resolves.toEqual({ kind: "applied" });
  expect(
    fetchApi.mock.calls.map(([url, init]) => [
      String(url),
      init?.method,
      init?.body,
    ]),
  ).toEqual([
    [`${route}/schemeRoles`, "PUT", '{"scheme_admin":true,"scheme_user":true}'],
    [route, "DELETE", undefined],
  ]);
});

test("checks exact team membership and keeps hidden values distinct from a missing member", async () => {
  const { teams, fetchApi } = setup();
  fetchApi
    .mockResolvedValueOnce(Response.json(row))
    .mockResolvedValueOnce(
      Response.json({ ...row, delete_at: -1, roles: "", scheme_user: false }),
    )
    .mockResolvedValueOnce(Response.json({ ...row, delete_at: 400 }))
    .mockResolvedValueOnce(
      Response.json(
        { id: "app.team.get_member.missing.app_error", status_code: 404 },
        { status: 404 },
      ),
    )
    .mockResolvedValueOnce(
      Response.json(
        { id: "app.team.get_member.missing.app_error" },
        { status: 404 },
      ),
    )
    .mockResolvedValueOnce(Response.json({ ...row, team_id: actor }));
  await expect(readTeamMemberState(teams, address)).resolves.toEqual({
    kind: "member",
    admin: false,
    guest: false,
  });
  await expect(readTeamMemberState(teams, address)).resolves.toEqual({
    kind: "hidden",
  });
  await expect(readTeamMemberState(teams, address)).resolves.toEqual({
    kind: "absent",
  });
  await expect(readTeamMemberState(teams, address)).resolves.toEqual({
    kind: "absent",
  });
  await expect(readTeamMemberState(teams, address)).rejects.toMatchObject({
    response: { status: 404 },
  });
  await expect(readTeamMemberState(teams, address)).rejects.toThrow(
    "different team member",
  );
});

test("reports a signed refusal and an ambiguous response without repeating a team write", async () => {
  const { teams, fetchApi } = setup();
  const code = "api.team.remove_member.group_constrained.app_error";
  fetchApi
    .mockResolvedValueOnce(
      Response.json({ id: code, status_code: 400 }, { status: 400 }),
    )
    .mockResolvedValueOnce(Response.json({ id: code }, { status: 400 }))
    .mockResolvedValueOnce(Response.json({}, { status: 503 }));
  await expect(
    changeTeamMember(teams, actor, address, { kind: "remove" }),
  ).resolves.toEqual({
    kind: "refused",
    refusal: { status: 400, code, message: null },
  });
  await expect(
    changeTeamMember(teams, actor, address, { kind: "remove" }),
  ).resolves.toEqual({ kind: "unconfirmed" });
  await expect(
    changeTeamMember(teams, actor, address, { kind: "remove" }),
  ).resolves.toEqual({ kind: "unconfirmed" });
  await expect(
    changeTeamMember(teams, address.userId, address, { kind: "remove" }),
  ).rejects.toThrow("Invalid Mattermost team member change");
  expect(fetchApi).toHaveBeenCalledTimes(3);
});

test("keeps a team removal pending when Mattermost reports a post-removal lookup error", async () => {
  const { teams, fetchApi } = setup();
  fetchApi
    .mockResolvedValueOnce(
      Response.json(
        { id: "app.user.missing_account.const", status_code: 404 },
        { status: 404 },
      ),
    )
    .mockResolvedValueOnce(Response.json({ ...row, delete_at: 400 }));
  await expect(
    changeTeamMember(teams, actor, address, { kind: "remove" }),
  ).resolves.toEqual({ kind: "unconfirmed" });
  await expect(readTeamMemberState(teams, address)).resolves.toEqual({
    kind: "absent",
  });
  expect(
    fetchApi.mock.calls.map(([url, init]) => [String(url), init?.method]),
  ).toEqual([
    [route, "DELETE"],
    [route, "GET"],
  ]);
});
