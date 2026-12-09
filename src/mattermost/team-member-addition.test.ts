import { createServer } from "node:http";
import { json } from "node:stream/consumers";
import { expect, test, vi } from "vitest";
import { Configuration, TeamsApi } from "../../vendor/mattermost/index.js";
import {
  addTeamMembers,
  readTeamInviteMemberships,
  searchTeamMemberCandidates,
  TeamCandidatePolicyUnavailable,
} from "./team-member-addition.ts";

const teamId = "t".repeat(26);
const viewer = "v".repeat(26);
const first = "a".repeat(26);
const second = "b".repeat(26);
const endpoint = "https://example.test/work";
const signal = new AbortController().signal;

test("uses the signed linked-group candidate scope and excludes the account's own profile", async () => {
  const fetchApi = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json({
        id: teamId,
        delete_at: 0,
        allow_open_invite: true,
        group_constrained: true,
      }),
    )
    .mockResolvedValueOnce(
      Response.json([
        {
          id: viewer,
          username: "vera-admin",
          delete_at: 0,
          roles: "system_user system_admin",
        },
        { id: first, username: "vera", delete_at: 0, roles: "system_user" },
        {
          id: second,
          username: "vera-guest",
          delete_at: 0,
          roles: "system_guest",
        },
      ]),
    );
  const config = new Configuration({
    basePath: endpoint,
    accessToken: "signed",
    fetchApi,
  });
  const result = await searchTeamMemberCandidates(
    config,
    viewer,
    teamId,
    " @vera ",
    signal,
  );
  expect(result.map(({ id }) => id)).toEqual([first]);
  expect(fetchApi.mock.calls.map(([url]) => url)).toEqual([
    `${endpoint}/api/v4/teams/${teamId}`,
    `${endpoint}/api/v4/users/search`,
  ]);
  const request = fetchApi.mock.calls[1][1];
  expect(new Headers(request?.headers).get("authorization")).toBe(
    "Bearer signed",
  );
  expect(JSON.parse(request?.body as string)).toEqual({
    term: "vera",
    not_in_team_id: teamId,
    group_constrained: true,
    allow_inactive: false,
    limit: 100,
  });
});

test("a private team with a policy marker stops before an unverified candidate read", async () => {
  const fetchApi = vi.fn<typeof fetch>().mockResolvedValueOnce(
    Response.json({
      id: teamId,
      delete_at: 0,
      allow_open_invite: false,
      policy_enforced: true,
    }),
  );
  const config = new Configuration({ basePath: endpoint, fetchApi });
  await expect(
    searchTeamMemberCandidates(config, viewer, teamId, "vera", signal),
  ).rejects.toBeInstanceOf(TeamCandidatePolicyUnavailable);
  expect(fetchApi.mock.calls.map(([url]) => url)).toEqual([
    `${endpoint}/api/v4/teams/${teamId}`,
  ]);
});

test("checks active membership with one signed request and accepts redacted roles", async () => {
  const fetchApi = vi
    .fn<typeof fetch>()
    .mockResolvedValue(
      Response.json([{ team_id: teamId, user_id: first, delete_at: -1 }]),
    );
  const teams = new TeamsApi(
    new Configuration({ basePath: endpoint, accessToken: "signed", fetchApi }),
  );
  await expect(
    readTeamInviteMemberships(teams, teamId, [first, second], signal),
  ).resolves.toEqual(new Set([first]));
  expect(fetchApi).toHaveBeenCalledOnce();
  const [url, request] = fetchApi.mock.calls[0];
  expect(url).toBe(`${endpoint}/api/v4/teams/${teamId}/members/ids`);
  expect(request?.method).toBe("POST");
  expect(new Headers(request?.headers).get("authorization")).toBe(
    "Bearer signed",
  );
  expect(JSON.parse(request?.body as string)).toEqual([first, second]);
});

test("rejects confirmations outside the requested membership scope", async () => {
  const fetchApi = vi
    .fn<typeof fetch>()
    .mockResolvedValue(
      Response.json([{ team_id: teamId, user_id: second, delete_at: 0 }]),
    );
  const teams = new TeamsApi(
    new Configuration({ basePath: endpoint, fetchApi }),
  );
  await expect(
    readTeamInviteMemberships(teams, teamId, [first], signal),
  ).rejects.toThrow("Invalid Mattermost team membership confirmation.");
});

test("reports success, refusal and a concurrent addition conflict separately", async () => {
  const third = "c".repeat(26);
  const fetchApi = vi.fn<typeof fetch>().mockResolvedValue(
    Response.json(
      [
        {
          user_id: second,
          member: null,
          error: { id: "fixture.denied", status_code: 400 },
        },
        {
          user_id: first,
          member: { team_id: teamId, user_id: first, delete_at: -1 },
          error: null,
        },
        {
          user_id: third,
          member: null,
          error: {
            id: "app.team.join_user_to_team.save_member.conflict.app_error",
            status_code: 400,
          },
        },
      ],
      { status: 201 },
    ),
  );
  const teams = new TeamsApi(
    new Configuration({ basePath: endpoint, accessToken: "signed", fetchApi }),
  );
  await expect(
    addTeamMembers(teams, viewer, teamId, [first, second, third], signal),
  ).resolves.toEqual({
    kind: "results",
    results: new Map([
      [first, { kind: "added" }],
      [
        second,
        {
          kind: "refused",
          refusal: { code: "fixture.denied", status: 400, message: null },
        },
      ],
      [third, { kind: "unconfirmed" }],
    ]),
  });
  expect(fetchApi).toHaveBeenCalledOnce();
  const [url, request] = fetchApi.mock.calls[0];
  expect(url).toBe(
    `${endpoint}/api/v4/teams/${teamId}/members/batch?graceful=true`,
  );
  expect(request?.method).toBe("POST");
  expect(JSON.parse(request?.body as string)).toEqual([
    { team_id: teamId, user_id: first },
    { team_id: teamId, user_id: second },
    { team_id: teamId, user_id: third },
  ]);
});

test("keeps a dispatched batch unconfirmed when the server closes before replying", async () => {
  const requests: unknown[] = [];
  const server = createServer(async (request, response) => {
    requests.push({
      method: request.method,
      path: request.url,
      authorization: request.headers.authorization,
      body: await json(request),
    });
    response.destroy();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("The test server has no TCP address.");
    const teams = new TeamsApi(
      new Configuration({
        basePath: `http://127.0.0.1:${address.port}/work`,
        accessToken: "signed",
      }),
    );
    await expect(
      addTeamMembers(teams, viewer, teamId, [first], signal),
    ).resolves.toEqual({ kind: "unconfirmed" });
    expect(requests).toEqual([
      {
        method: "POST",
        path: `/work/api/v4/teams/${teamId}/members/batch?graceful=true`,
        authorization: "Bearer signed",
        body: [{ team_id: teamId, user_id: first }],
      },
    ]);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test("rejects an invalid selection without signing and treats contradictory receipt addresses as unconfirmed", async () => {
  const success = {
    user_id: first,
    member: { team_id: teamId, user_id: first, delete_at: 0 },
    error: null,
  };
  const fetchApi = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json([success, success], { status: 201 }))
    .mockResolvedValueOnce(
      Response.json([success, { ...success, user_id: second }], {
        status: 201,
      }),
    )
    .mockResolvedValueOnce(
      Response.json(
        [
          success,
          {
            user_id: second,
            member: { team_id: viewer, user_id: second, delete_at: 0 },
            error: null,
          },
        ],
        { status: 201 },
      ),
    );
  const teams = new TeamsApi(
    new Configuration({ basePath: endpoint, fetchApi }),
  );
  for (const invalid of [[], [first, first], [viewer], ["bad"]])
    await expect(
      addTeamMembers(teams, viewer, teamId, invalid, signal),
    ).rejects.toThrow(TypeError);
  expect(fetchApi).not.toHaveBeenCalled();
  for (const receiptIssue of ["duplicate", "foreign member", "foreign team"])
    await expect(
      addTeamMembers(teams, viewer, teamId, [first, second], signal),
      receiptIssue,
    ).resolves.toEqual({ kind: "unconfirmed" });
  expect(fetchApi).toHaveBeenCalledTimes(3);
});
