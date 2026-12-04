import assert from "node:assert/strict";
import { test } from "node:test";
import { createRestTransport } from "../../src/mattermost/rest-transport.ts";
import {
  Configuration,
  RequiredError,
  ResponseError,
  StatusApi,
  UserFromJSON,
  UsersApi,
  UserToJSON,
} from "../../vendor/mattermost/index.js";
import { listen } from "./test-server.ts";

const botDescription = "First **literal** line.\nВторая строка.";

test("author autocomplete requires a team before dispatch, including without a channel", async (t) => {
  const send = t.mock.fn(async () => Response.json({ users: [] }));
  const api = new UsersApi(new Configuration({ fetchApi: send }));
  for (const inChannel of [undefined, "c".repeat(26)]) {
    await assert.rejects(
      api.autocompleteUsers({ inTeam: "", inChannel, name: "", limit: 25 }),
      { name: "RequiredError", field: "inTeam" },
    );
  }
  assert.equal(send.mock.callCount(), 0);
  await api.autocompleteUsers({ inTeam: "t".repeat(26), name: "", limit: 25 });
  assert.equal(send.mock.callCount(), 1);
});

test("the generated profile codecs preserve optional identity fields", () => {
  for (const wire of [
    { username: "ordinary", position: "", remote_id: "" },
    { username: "bot-user", is_bot: true },
    { username: "bot-user", is_bot: true, bot_description: botDescription },
    {
      username: "local-alias",
      position: "Developer",
      remote_id: "r".repeat(26),
      props: { RemoteUsername: "remote-user" },
    },
    { username: "partial" },
  ]) {
    const profile = UserFromJSON(wire);
    assert.equal(profile.position, wire.position);
    assert.equal(profile.remoteId, wire.remote_id);
    assert.equal(profile.isBot, wire.is_bot);
    assert.equal(profile.botDescription, wire.bot_description);
    assert.deepEqual(JSON.parse(JSON.stringify(UserToJSON(profile))), wire);
  }
});

const botUser = { id: "b".repeat(26), username: "bot-user", is_bot: true };
for (const { path, read, batch } of [
  {
    path: `/api/v4/users/${botUser.id}`,
    read: (api: UsersApi) => api.getUser({ userId: botUser.id }),
    batch: false,
  },
  {
    path: "/api/v4/users/ids",
    read: async (api: UsersApi) =>
      (await api.getUsersByIds({ requestBody: [botUser.id] }))[0],
    batch: true,
  },
  {
    path: "/api/v4/users/usernames",
    read: async (api: UsersApi) =>
      (await api.getUsersByUsernames({ requestBody: [botUser.username] }))[0],
    batch: true,
  },
]) {
  test(`${path} preserves the bot description and a profile with the field omitted`, async () => {
    for (const wire of [
      { ...botUser, bot_description: botDescription },
      { ...botUser, bot_description: undefined },
    ]) {
      const api = new UsersApi(
        new Configuration({
          basePath: "https://chat.example.test",
          fetchApi: async (input) => {
            assert.equal(new URL(String(input)).pathname, path);
            return Response.json(batch ? [wire] : wire);
          },
        }),
      );
      const { id, username, isBot, botDescription } = await read(api);
      assert.equal(id, botUser.id);
      assert.equal(username, botUser.username);
      assert.equal(isBot, true);
      assert.equal(botDescription, wire.bot_description);
    }
  });
}

test("presence keeps an empty server response distinct from an explicit offline row", async () => {
  const userId = "u".repeat(26);
  for (const wire of [[], [{ user_id: userId, status: "offline" }]]) {
    const api = new StatusApi(
      new Configuration({
        basePath: "https://chat.example.test",
        fetchApi: async () => Response.json(wire),
      }),
    );
    const statuses = await api.getUsersStatusesByIds({ requestBody: [userId] });
    assert.deepEqual(
      statuses.map(({ userId, status, dndEndTime }) => [
        userId,
        status,
        dndEndTime,
      ]),
      wire.map((row) => [row.user_id, row.status, undefined]),
    );
  }
});

for (const prefix of ["", "/teams/chat"]) {
  test(`the generated client posts a single ID array at ${prefix || "/"}`, async (t) => {
    const ids = ["a".repeat(26), "b".repeat(26)];
    let visits = 0;
    const { base } = await listen(t, async (request, response) => {
      visits++;
      assert.equal(request.method, "POST");
      assert.equal(
        request.url,
        `${prefix}/api/v4/users/ids${visits === 1 ? "?since=123" : ""}`,
      );
      assert.equal(request.headers["content-type"], "application/json");
      assert.equal(request.headers.cookie, undefined);
      const chunks: Buffer[] = [];
      for await (const part of request) chunks.push(part);
      assert.deepEqual(Buffer.concat(chunks), Buffer.from(JSON.stringify(ids)));
      const signed =
        request.headers.authorization === "Bearer synthetic-session";
      response.writeHead(signed ? 200 : 401, {
        "Content-Type": "application/json",
      });
      response.end(
        JSON.stringify(
          signed
            ? [
                { id: ids[1], first_name: "Юлия" },
                { id: ids[0], first_name: "Ada" },
              ]
            : { message: "session required" },
        ),
      );
    });
    const transport = createRestTransport(base + prefix, fetch);
    const signed = new UsersApi(
      new Configuration({ ...transport, accessToken: "synthetic-session" }),
    );
    const response = await signed.getUsersByIdsRaw({
      requestBody: ids,
      since: 123,
    });
    assert.equal(response.raw.status, 200);
    assert.deepEqual(
      (await response.value()).map((u) => [u.id, u.firstName]),
      [
        [ids[1], "Юлия"],
        [ids[0], "Ada"],
      ],
    );
    const anonymous = new UsersApi(new Configuration(transport));
    await assert.rejects(
      anonymous.getUsersByIds({ requestBody: ids }),
      (e) => e instanceof ResponseError && e.response.status === 401,
    );
    // @ts-expect-error Also check calls arriving from an untyped consumer.
    await assert.rejects(anonymous.getUsersByIds({}), RequiredError);
    assert.equal(visits, 2);
  });
}

test("the generated status PUT keeps the installation prefix and omits an unspecified DND deadline", async (t) => {
  const userId = "u".repeat(26);
  const wire = [
    { user_id: userId, status: "dnd", dnd_end_time: 1700003609 },
    { user_id: userId, status: "online" },
  ];
  let visits = 0;
  const { base } = await listen(t, async (req, res) => {
    assert.equal(req.method, "PUT");
    assert.equal(req.url, `/install/api/v4/users/${userId}/status`);
    assert.equal(req.headers.authorization, "Bearer fixture-status");
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    assert.deepEqual(
      JSON.parse(Buffer.concat(chunks).toString()),
      wire[visits],
    );
    const status = wire[visits++].status;
    res.writeHead(200, { "Content-Type": "application/json" }).end(
      JSON.stringify({
        user_id: userId,
        status,
        manual: status === "dnd",
        last_activity_at: 123,
        dnd_end_time: status === "dnd" ? 1700003580 : 0,
      }),
    );
  });
  const transport = createRestTransport(base + "/install", fetch);
  const api = new StatusApi(
    new Configuration({ ...transport, accessToken: "fixture-status" }),
  );
  const dnd = await api.updateUserStatus({
    userId,
    updateUserStatusRequest: { userId, status: "dnd", dndEndTime: 1700003609 },
  });
  assert.deepEqual(dnd, {
    userId,
    status: "dnd",
    manual: true,
    lastActivityAt: 123,
    dndEndTime: 1700003580,
  });
  const online = await api.updateUserStatus({
    userId,
    updateUserStatusRequest: { userId, status: "online" },
  });
  assert.equal(online.manual, false);
  assert.equal(visits, 2);
});
