import assert from "node:assert/strict";
import { json } from "node:stream/consumers";
import { test } from "node:test";
import { createRestTransport } from "../../src/mattermost/rest-transport.ts";
import {
  ChannelsApi,
  Configuration,
  instanceOfUpdateTeamMemberSchemeRolesRequest,
  RequiredError,
  ResponseError,
  SharedChannelsApi,
  TeamsApi,
  UpdateTeamMemberSchemeRolesRequestFromJSON,
  UpdateTeamMemberSchemeRolesRequestToJSON,
  UsersApi,
} from "../../vendor/mattermost/index.js";
import { listen } from "./test-server.ts";

const userId = "u".repeat(26);
const teamId = "T".repeat(26);
const channelId = "c".repeat(26);

for (const prefix of ["", "/teams/chat"]) {
  test(`reads the user's teams, channels and memberships at ${prefix || "/"}`, async (t) => {
    const requests: string[] = [];
    const responses = [
      [{ id: teamId, display_name: "Team" }],
      [{ id: channelId, name: "town-square", team_id: teamId }],
      [{ user_id: userId, channel_id: channelId }],
      [],
    ];
    const { base } = await listen(t, (req, res) => {
      assert.equal(req.method, "GET");
      assert.equal(req.headers.cookie, undefined);
      requests.push(req.url ?? "");
      const authorized =
        req.headers.authorization === "Bearer synthetic-session";
      const body = authorized ? responses.shift() : { message: "sign in" };
      assert.notEqual(body, undefined);
      res.writeHead(authorized ? 200 : 401, {
        "Content-Type": "application/json",
      });
      res.end(JSON.stringify(body));
    });
    const transport = createRestTransport(base + prefix, fetch);
    const config = new Configuration({
      ...transport,
      accessToken: "synthetic-session",
    });
    const teams = await new TeamsApi(config).getTeamsForUser({ userId: "me" });
    assert.equal(teams[0]?.id, teamId);
    assert.equal(teams[0]?.displayName, "Team");
    const api = new ChannelsApi(config);
    const channels = await api.getChannelsForTeamForUser({
      userId,
      teamId,
      includeDeleted: true,
      lastDeleteAt: 123,
    });
    assert.equal(channels[0]?.teamId, teamId);
    assert.equal(channels[0]?.name, "town-square");
    assert.equal(channels[0]?.id, channelId);
    const members = await api.getChannelMembersForUser({
      userId: "me",
      teamId,
    });
    assert.equal(members[0]?.channelId, channels[0]?.id);
    assert.equal(members[0]?.userId, userId);
    assert.deepEqual(
      await api.getChannelsForTeamForUser({ userId: "me", teamId }),
      [],
    );
    await assert.rejects(
      new TeamsApi(new Configuration(transport)).getTeamsForUser({
        userId: "me",
      }),
      (e) => e instanceof ResponseError && e.response.status === 401,
    );
    assert.deepEqual(requests, [
      `${prefix}/api/v4/users/me/teams`,
      `${prefix}/api/v4/users/${userId}/teams/${teamId}/channels?include_deleted=true&last_delete_at=123`,
      `${prefix}/api/v4/users/me/teams/${teamId}/channels/members`,
      `${prefix}/api/v4/users/me/teams/${teamId}/channels`,
      `${prefix}/api/v4/users/me/teams`,
    ]);
    assert.equal(responses.length, 0);
  });
}

test("checks the generated team role flags before narrowing an unknown request", () => {
  const valid = { schemeAdmin: true, schemeUser: true };
  for (const [request, expected] of [
    [valid, true],
    [{ ...valid, schemeGuest: false }, true],
    [{ ...valid, schemeGuest: true }, false],
    [{ ...valid, schemeUser: false }, false],
    [{ ...valid, schemeAdmin: "true" }, false],
  ] as const) {
    assert.equal(
      instanceOfUpdateTeamMemberSchemeRolesRequest(request),
      expected,
    );
  }
});

test("validates the generated team role request when decoding its wire shape", () => {
  const valid = { scheme_admin: true, scheme_user: true };
  assert.deepEqual(
    UpdateTeamMemberSchemeRolesRequestToJSON(
      UpdateTeamMemberSchemeRolesRequestFromJSON(valid),
    ),
    { ...valid, scheme_guest: undefined },
  );
  assert.deepEqual(
    UpdateTeamMemberSchemeRolesRequestFromJSON({
      ...valid,
      scheme_guest: false,
    }),
    {
      schemeAdmin: true,
      schemeUser: true,
      schemeGuest: false,
    },
  );
  for (const invalid of [
    null,
    { ...valid, scheme_user: false },
    { ...valid, scheme_guest: true },
    { ...valid, scheme_guest: null },
  ]) {
    assert.throws(
      () => UpdateTeamMemberSchemeRolesRequestFromJSON(invalid),
      TypeError,
    );
  }
});

test("the generated team membership batch rejects an empty request before sending it", async () => {
  const requests: string[] = [];
  const api = new TeamsApi(
    new Configuration({
      basePath: "https://fixture.test",
      fetchApi: async (url) => {
        requests.push(String(url));
        return Response.json([]);
      },
    }),
  );
  await assert.rejects(
    api.getTeamMembersByIds({ teamId, requestBody: [] }),
    RequiredError,
  );
  assert.deepEqual(requests, []);
  assert.deepEqual(
    await api.getTeamMembersByIds({ teamId, requestBody: [userId] }),
    [],
  );
  assert.deepEqual(requests, [
    `https://fixture.test/api/v4/teams/${teamId}/members/ids`,
  ]);
});

test("changes a single team membership under the installation prefix", async (t) => {
  const member = { team_id: teamId, user_id: userId };
  const calls: {
    method?: string;
    path?: string;
    auth?: string;
    type?: string;
    body: string;
  }[] = [];
  const { base } = await listen(t, async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const add = req.method === "POST";
    calls.push({
      method: req.method,
      path: req.url,
      auth: req.headers.authorization,
      type: req.headers["content-type"],
      body: Buffer.concat(chunks).toString(),
    });
    res
      .writeHead(add ? 201 : 200, { "Content-Type": "application/json" })
      .end(JSON.stringify(add ? member : { status: "OK" }));
  });
  const api = new TeamsApi(
    new Configuration({
      ...createRestTransport(base + "/team/chat", fetch),
      accessToken: "synthetic-session",
    }),
  );
  const route = `/team/chat/api/v4/teams/${teamId}/members`;
  const target = { teamId, userId };
  const added = await api.addTeamMember({
    teamId,
    addTeamMemberRequest: target,
  });
  assert.equal(added.userId, userId);
  assert.equal(added.teamId, teamId);
  assert.equal((await api.removeTeamMember(target)).status, "OK");
  const [post, remove] = calls;
  assert.equal(calls.length, 2);
  assert.ok(post && remove);
  assert.deepEqual(
    [post.method, post.path, post.auth, post.type],
    ["POST", route, "Bearer synthetic-session", "application/json"],
  );
  assert.deepEqual(JSON.parse(post.body), member);
  assert.deepEqual(
    [remove.method, remove.path, remove.auth, remove.body],
    ["DELETE", route + "/" + userId, "Bearer synthetic-session", ""],
  );
});

test("requests only policy-matched candidates for the selected team and term", async (t) => {
  const policyMatches = [
    { id: userId, username: "vera-match", term: "Vera Test", eligible: true },
    {
      id: "v".repeat(26),
      username: "vera-other",
      term: "Vera Test",
      eligible: false,
    },
    {
      id: "s".repeat(26),
      username: "sam-match",
      term: "Sam Test",
      eligible: true,
    },
  ];
  const { base } = await listen(t, (req, res) => {
    assert.equal(req.method, "GET");
    assert.equal(req.headers.authorization, "Bearer synthetic-session");
    const url = new URL(req.url ?? "", "https://example.test");
    if (url.pathname === `/team/chat/api/v4/teams/${teamId}`) {
      assert.equal(url.search, "");
      res.writeHead(200, { "Content-Type": "application/json" }).end(
        JSON.stringify({
          id: teamId,
          delete_at: 0,
          allow_open_invite: false,
          policy_enforced: true,
        }),
      );
      return;
    }
    assert.equal(url.pathname, "/team/chat/api/v4/users");
    assert.deepEqual(Object.fromEntries(url.searchParams), {
      not_in_team: teamId,
      per_page: "20",
      abac_match_only: "true",
      term: "Vera Test",
    });
    res
      .writeHead(200, { "Content-Type": "application/json" })
      .end(
        JSON.stringify(
          policyMatches
            .filter(
              ({ term, eligible }) =>
                eligible && term === url.searchParams.get("term"),
            )
            .map(({ id, username }) => ({ id, username })),
        ),
      );
  });
  const config = new Configuration({
    ...createRestTransport(base + "/team/chat", fetch),
    accessToken: "synthetic-session",
  });
  const selected = await new TeamsApi(config).getTeam({ teamId });
  assert.equal(selected.policyEnforced, true);
  assert.equal(selected.allowOpenInvite, false);
  const candidates = await new UsersApi(config).getUsers({
    notInTeam: selected.id,
    perPage: 20,
    abacMatchOnly: true,
    term: "Vera Test",
  });
  assert.deepEqual(
    candidates.map(({ id }) => id),
    [userId],
  );
});

test("serializes the group filter with active nonmembers of the selected team", async (t) => {
  const { base } = await listen(t, async (req, res) => {
    assert.equal(req.method, "POST");
    assert.equal(req.url, "/team/chat/api/v4/users/search");
    assert.equal(req.headers.authorization, "Bearer synthetic-session");
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    assert.deepEqual(JSON.parse(Buffer.concat(chunks).toString()), {
      term: "vera",
      not_in_team_id: teamId,
      group_constrained: true,
      allow_inactive: false,
    });
    res.writeHead(200, { "Content-Type": "application/json" }).end("[]");
  });
  const users = new UsersApi(
    new Configuration({
      ...createRestTransport(base + "/team/chat", fetch),
      accessToken: "synthetic-session",
    }),
  );
  assert.deepEqual(
    await users.searchUsers({
      searchUsersRequest: {
        term: "vera",
        notInTeamId: teamId,
        groupConstrained: true,
        allowInactive: false,
      },
    }),
    [],
  );
});

test("preserves repeated and foreign batch receipts and enforces graceful mode", async (t) => {
  const foreign = "v".repeat(26);
  const receipts = [
    {
      user_id: userId,
      member: { user_id: userId, team_id: teamId },
      error: null,
    },
    {
      user_id: userId,
      member: null,
      error: { id: "duplicate.app_error", status_code: 400 },
    },
    {
      user_id: foreign,
      member: { user_id: foreign, team_id: teamId },
      error: null,
    },
  ];
  let requests = 0;
  const { base } = await listen(t, (req, res) => {
    requests++;
    assert.equal(req.method, "POST");
    assert.equal(
      req.url,
      `/team/chat/api/v4/teams/${teamId}/members/batch?graceful=true`,
    );
    assert.equal(req.headers.authorization, "Bearer synthetic-session");
    req.resume();
    res
      .writeHead(201, { "Content-Type": "application/json" })
      .end(JSON.stringify(receipts));
  });
  const api = new TeamsApi(
    new Configuration({
      ...createRestTransport(base + "/team/chat", fetch),
      accessToken: "synthetic-session",
    }),
  );
  const request = { teamId, addTeamMemberRequest: [{ teamId, userId }] };
  await assert.rejects(
    api.addTeamMembers({ ...request, graceful: false as unknown as true }),
    RequiredError,
  );
  assert.equal(requests, 0);
  const decoded = await api.addTeamMembers({ ...request, graceful: true });
  assert.equal(requests, 1);
  assert.deepEqual(
    decoded.map(({ userId: id, member, error }) => [
      id,
      member?.userId ?? null,
      member?.teamId ?? null,
      error?.id ?? null,
      error?.statusCode ?? null,
    ]),
    [
      [userId, userId, teamId, null, null],
      [userId, null, null, "duplicate.app_error", 400],
      [foreign, foreign, teamId, null, null],
    ],
  );
});

test("the generated email invitation requires graceful mode and reads mixed receipts", async (t) => {
  const sent = "candidate@example.test";
  const refused = "other@blocked.example.test";
  const emails = [sent, refused];
  const requests: unknown[] = [];
  const { base } = await listen(t, async (req, res) => {
    requests.push([
      req.method,
      req.url,
      req.headers.authorization,
      await json(req),
    ]);
    res.writeHead(200, { "Content-Type": "application/json" }).end(
      JSON.stringify([
        { email: sent, error: null },
        { email: refused, error: { id: "fixture.refused", status_code: 400 } },
      ]),
    );
  });
  const teams = new TeamsApi(
    new Configuration({
      ...createRestTransport(`${base}/team/chat`, fetch),
      accessToken: "synthetic-session",
    }),
  );
  const request = { teamId, inviteUsersToTeamRequest: { emails } };
  await assert.rejects(
    teams.inviteUsersToTeam({ ...request, graceful: false as unknown as true }),
    RequiredError,
  );
  assert.equal(requests.length, 0);
  const result = await teams.inviteUsersToTeam({ ...request, graceful: true });
  assert.deepEqual(requests, [
    [
      "POST",
      `/team/chat/api/v4/teams/${teamId}/invite/email?graceful=true`,
      "Bearer synthetic-session",
      { emails },
    ],
  ]);
  assert.deepEqual(
    result.map(({ email, error }) => [email, error?.id ?? null]),
    [
      [sent, null],
      [refused, "fixture.refused"],
    ],
  );
});

test("an empty managed category map is a successful team-scoped read", async (t) => {
  const { base } = await listen(t, (req, res) => {
    assert.equal(req.method, "GET");
    assert.equal(
      req.url,
      `/team/chat/api/v4/teams/${teamId}/channels/managed_categories`,
    );
    assert.equal(req.headers.authorization, "Bearer synthetic-session");
    res.writeHead(200, { "Content-Type": "application/json" }).end("{}");
  });
  const api = new ChannelsApi(
    new Configuration({
      ...createRestTransport(base + "/team/chat", fetch),
      accessToken: "synthetic-session",
    }),
  );
  assert.deepEqual(await api.getManagedCategories({ teamId }), {});
});

test("reads both DM decisions without treating an unavailable operation as a refusal", async (t) => {
  const responses = [true, false];
  let requests = 0;
  const { base } = await listen(t, (req, res) => {
    requests++;
    assert.equal(req.method, "GET");
    assert.equal(
      req.url,
      `/chat/api/v4/sharedchannels/users/me/can_dm/${userId}`,
    );
    assert.equal(req.headers.authorization, "Bearer synthetic-session");
    const answer = responses.shift();
    res.writeHead(answer === undefined ? 404 : 200, {
      "content-type": "application/json",
    });
    res.end(
      JSON.stringify(
        answer === undefined
          ? { id: "api.context.404.app_error" }
          : { can_dm: answer },
      ),
    );
  });
  const api = new SharedChannelsApi(
    new Configuration({
      ...createRestTransport(`${base}/chat`, fetch),
      accessToken: "synthetic-session",
    }),
  );
  const pair = { userId: "me", otherUserId: userId };
  for (const expected of [true, false])
    assert.deepEqual(await api.canUserDirectMessage(pair), { canDm: expected });
  await assert.rejects(
    api.canUserDirectMessage(pair),
    (error: unknown) =>
      error instanceof ResponseError && error.response.status === 404,
  );
  assert.equal(requests, 3);
});

test("invites guests with fixed channels and decodes each signed result", async (t) => {
  const invited = "anna@example.test";
  const refused = "mark@blocked.example.test";
  const requests: unknown[] = [];
  const { base } = await listen(t, async (req, res) => {
    assert.equal(req.method, "POST");
    assert.equal(
      req.url,
      `/chat/api/v4/teams/${teamId}/invite-guests/email?graceful=true`,
    );
    assert.equal(req.headers.authorization, "Bearer synthetic-session");
    requests.push(await json(req));
    res.writeHead(200, { "Content-Type": "application/json" }).end(
      JSON.stringify([
        { email: invited, error: null },
        {
          email: refused,
          error: {
            id: "api.team.invite_members.invalid_email.app_error",
            status_code: 400,
          },
        },
      ]),
    );
  });
  const api = new TeamsApi(
    new Configuration({
      ...createRestTransport(`${base}/chat`, fetch),
      accessToken: "synthetic-session",
    }),
  );
  const request = {
    teamId,
    inviteGuestsToTeamRequest: {
      emails: [invited, refused],
      channels: [channelId],
    },
  };
  await assert.rejects(
    api.inviteGuestsToTeam({ ...request, graceful: false as unknown as true }),
    RequiredError,
  );
  const missingBody = {
    name: "RequiredError",
    field: "inviteGuestsToTeamRequest",
  };
  await assert.rejects(
    // @ts-expect-error JavaScript callers can omit the required body.
    api.inviteGuestsToTeam({ teamId, graceful: true }),
    missingBody,
  );
  await assert.rejects(
    api.inviteGuestsToTeam({
      teamId,
      graceful: true,
      // @ts-expect-error JavaScript callers can pass a null body.
      inviteGuestsToTeamRequest: null,
    }),
    missingBody,
  );
  for (const field of ["emails", "channels"] as const) {
    await assert.rejects(
      api.inviteGuestsToTeam({
        ...request,
        graceful: true,
        inviteGuestsToTeamRequest: {
          ...request.inviteGuestsToTeamRequest,
          [field]: [],
        },
      }),
      { name: "RequiredError", field: `inviteGuestsToTeamRequest.${field}` },
    );
  }
  assert.deepEqual(requests, []);
  const rows = await api.inviteGuestsToTeam({ ...request, graceful: true });
  assert.deepEqual(requests, [request.inviteGuestsToTeamRequest]);
  assert.equal(rows[0]?.email, invited);
  assert.equal(rows[0]?.error, null);
  assert.equal(rows[1]?.email, refused);
  assert.equal(
    rows[1]?.error?.id,
    "api.team.invite_members.invalid_email.app_error",
  );
});
