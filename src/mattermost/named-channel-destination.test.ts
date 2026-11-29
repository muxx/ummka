import { expect, test, vi } from "vitest";
import { Configuration } from "../../vendor/mattermost/index.js";
import {
  readGroupLinkDestination,
  readNamedChannelDestination,
} from "./named-channel-destination.ts";

const user = "u".repeat(26);
const team = {
  id: "t".repeat(26),
  type: "O",
  name: "engineering",
  display_name: "Engineering",
  delete_at: 0,
  allow_open_invite: true,
};
const room = {
  id: "c".repeat(26),
  team_id: team.id,
  type: "P",
  name: "build",
  display_name: "Build",
  delete_at: 0,
};
const member = { team_id: team.id, user_id: user, delete_at: 0 };
function fixture(...responses: Response[]) {
  const fetchApi = vi.fn<typeof fetch>(async (_url, options) => {
    expect(options?.method).toBe("GET");
    const next = responses.shift();
    if (!next) throw Error("Unexpected extra request");
    return next;
  });
  const config = new Configuration({
    basePath: "https://chat.example.test/prefix",
    fetchApi,
  });
  return {
    read: () => readNamedChannelDestination(config, user, team.name, room.name),
    fetchApi,
    config,
  };
}
const ok = (value: unknown) => Response.json(value);
const fail = (status: number) => Response.json({ id: "fixture" }, { status });

test("joining a new team can be confirmed before reading its channel", async () => {
  const { read, fetchApi } = fixture(
    ok(team),
    ok([{ ...member, delete_at: 14 }]),
  );
  expect(await read()).toEqual({
    kind: "join-team",
    team: { id: team.id, name: team.name, displayName: "Engineering" },
  });
  expect(fetchApi).toHaveBeenCalledTimes(2);
});
test("an invitation-only or constrained team cannot offer an open join", async () => {
  for (const fields of [
    { type: "I" },
    { group_constrained: true },
    { allow_open_invite: false },
  ]) {
    expect(await fixture(ok({ ...team, ...fields }), ok([])).read()).toEqual({
      kind: "unavailable",
    });
  }
});
test("hidden, missing and archived teams do not reveal a room", async () => {
  for (const reply of [fail(403), fail(404), ok({ ...team, delete_at: 130 })])
    expect(await fixture(reply).read()).toEqual({ kind: "unavailable" });
});
test("coordinates, membership and archive status describe the same signed destination", async () => {
  const { read, fetchApi } = fixture(
    ok(team),
    ok([member]),
    ok({ ...room, delete_at: 123 }),
    ok([{ user_id: user, channel_id: room.id }]),
  );
  expect(await read()).toMatchObject({
    kind: "channel",
    team: { id: team.id },
    channel: { id: room.id, type: "P", archived: true, membership: "member" },
  });
  expect(fetchApi.mock.calls.map(([url]) => String(url))).toEqual(
    [
      "teams/name/engineering",
      "users/me/teams/members",
      "teams/name/engineering/channels/name/build?include_deleted=true",
      `users/me/teams/${team.id}/channels/members`,
    ].map((path) => `https://chat.example.test/prefix/api/v4/${path}`),
  );
});
test("a response from another team or name and inconsistent membership rows fail", async () => {
  for (const fields of [
    { team_id: "x".repeat(26) },
    { name: "different" },
    { type: "D" },
    { delete_at: -1 },
  ])
    await expect(
      fixture(ok(team), ok([member]), ok({ ...room, ...fields })).read(),
    ).rejects.toThrow(TypeError);
  for (const rows of [
    [{ ...member, user_id: "x".repeat(26) }],
    [member, member],
  ])
    await expect(fixture(ok(team), ok(rows)).read()).rejects.toThrow(TypeError);
  await expect(fixture(ok({ ...team, name: "other" })).read()).rejects.toThrow(
    TypeError,
  );
});
test("access, partial responses and failures of membership reads remain distinct", async () => {
  expect(await fixture(ok(team), ok([member]), fail(404)).read()).toEqual({
    kind: "unavailable",
  });
  for (const replies of [
    [fail(401)],
    [fail(500)],
    [ok(team), fail(403)],
    [ok(team), ok([member]), ok(room), fail(404)],
  ])
    await expect(fixture(...replies).read()).rejects.toHaveProperty("response");
  await expect(
    fixture(Response.json(team, { status: 206 })).read(),
  ).rejects.toThrow(TypeError);
});
test("invalid input and an already cancelled read never reach transport", async () => {
  const { config, fetchApi } = fixture();
  await expect(
    readNamedChannelDestination(config, user, team.name, "../../me"),
  ).rejects.toThrow(TypeError);
  await expect(
    readNamedChannelDestination(
      config,
      user,
      team.name,
      room.name,
      AbortSignal.abort(),
    ),
  ).rejects.toHaveProperty("name", "AbortError");
  expect(fetchApi).not.toHaveBeenCalled();
});

test.each([403, 404, 206])(
  "releases an unread named destination response on HTTP %s",
  async (status) => {
    const cancel = vi.fn();
    const response = new Response(new ReadableStream({ cancel }), { status });
    const { read, fetchApi } = fixture(ok(team), ok([member]), response);
    if (status === 206) await expect(read()).rejects.toThrow(TypeError);
    else await expect(read()).resolves.toEqual({ kind: "unavailable" });
    expect(cancel).toHaveBeenCalledOnce();
    expect(fetchApi).toHaveBeenCalledTimes(3);
  },
);

const group = {
  ...room,
  id: "g".repeat(26),
  team_id: "",
  name: "a".repeat(40),
  type: "G",
};
const groupMember = { user_id: user, channel_id: group.id };
test.each([undefined, group.id])(
  "a group link confirms its existing conversation and the reader's membership (%s)",
  async (knownId) => {
    const { config, fetchApi } = fixture(
      ok(team),
      ok([member]),
      ok(group),
      ok(groupMember),
    );
    expect(
      await readGroupLinkDestination(
        config,
        user,
        team.name,
        group.name,
        knownId,
      ),
    ).toMatchObject({
      kind: "group",
      team: { id: team.id },
      channelId: group.id,
    });
    expect(
      fetchApi.mock.calls.map(([url]) => String(url).split("/api/v4/")[1]),
    ).toEqual([
      "teams/name/engineering",
      "users/me/teams/members",
      knownId
        ? `channels/${group.id}`
        : `teams/name/engineering/channels/name/${group.name}?include_deleted=true`,
      `channels/${group.id}/members/${user}`,
    ]);
  },
);
test.each([
  { type: "O", team_id: team.id },
  { type: "D", team_id: "" },
  { name: "b".repeat(40) },
  { delete_at: 1 },
  { team_id: team.id },
  { id: "z".repeat(26) },
])(
  "a group link cannot open a colliding, archived or replaced channel (%o)",
  async (patch) => {
    const { config, fetchApi } = fixture(
      ok(team),
      ok([member]),
      ok({ ...group, ...patch }),
    );
    expect(
      await readGroupLinkDestination(
        config,
        user,
        team.name,
        group.name,
        group.id,
      ),
    ).toEqual({ kind: "unavailable" });
    expect(fetchApi).toHaveBeenCalledTimes(3);
  },
);
test("leaves a hidden group inaccessible and rejects another user's membership", async () => {
  for (const code of [403, 404]) {
    const { config } = fixture(ok(team), ok([member]), ok(group), fail(code));
    expect(
      await readGroupLinkDestination(config, user, team.name, group.name),
    ).toEqual({ kind: "unavailable" });
  }
  const { config } = fixture(
    ok(team),
    ok([member]),
    ok(group),
    ok({ ...groupMember, user_id: "x".repeat(26) }),
  );
  await expect(
    readGroupLinkDestination(config, user, team.name, group.name),
  ).rejects.toThrow(TypeError);
});
test("an open-team invitation never probes a group before consent", async () => {
  const { config, fetchApi } = fixture(ok(team), ok([]));
  expect(
    await readGroupLinkDestination(config, user, team.name, group.name),
  ).toMatchObject({ kind: "join-team" });
  expect(fetchApi).toHaveBeenCalledTimes(2);
});

test.each(["channel", "membership"] as const)(
  "aborting an in-flight group %s read cannot resolve a destination",
  async (stage) => {
    const controller = new AbortController();
    const reason = new DOMException("Route closed", "AbortError");
    const { config, fetchApi } = fixture();
    fetchApi
      .mockResolvedValueOnce(ok(team))
      .mockResolvedValueOnce(ok([member]));
    if (stage === "membership") fetchApi.mockResolvedValueOnce(ok(group));
    fetchApi.mockImplementationOnce(async (_url, options) => {
      expect(options?.signal).toBe(controller.signal);
      controller.abort(reason);
      return ok(stage === "channel" ? group : groupMember);
    });
    await expect(
      readGroupLinkDestination(
        config,
        user,
        team.name,
        group.name,
        undefined,
        controller.signal,
      ),
    ).rejects.toBe(reason);
    expect(fetchApi).toHaveBeenCalledTimes(stage === "channel" ? 3 : 4);
  },
);

test.each([
  [undefined, undefined, "confirm"],
  [false, undefined, "confirm"],
  [true, "true", "request"],
  [true, "false", "confirm"],
  [true, "", "confirm"],
  [true, "TRUE", "confirm"],
  [true, undefined, "confirm"],
] as const)(
  "private channel discovery %s and client setting %s require %s",
  async (discoverable, flag, expected) => {
    const { read, fetchApi } = fixture(
      ok(team),
      ok([member]),
      ok({ ...room, discoverable }),
      ok([]),
      ...(discoverable ? [ok({ FeatureFlagDiscoverableChannels: flag })] : []),
    );
    expect(await read()).toMatchObject({
      channel: { membership: "absent", privateAdmission: expected },
    });
    expect(fetchApi).toHaveBeenCalledTimes(discoverable ? 5 : 4);
    if (discoverable)
      expect(String(fetchApi.mock.lastCall?.[0])).toMatch(
        /\/api\/v4\/config\/client\?format=old$/,
      );
  },
);
test("current members, archived and public channels need no admission decision", async () => {
  for (const [channel, rows] of [
    [room, [{ user_id: user, channel_id: room.id }]],
    [{ ...room, delete_at: 1 }, []],
    [{ ...room, type: "O" }, []],
  ] as const) {
    const { read, fetchApi } = fixture(
      ok(team),
      ok([member]),
      ok({ ...channel, discoverable: true }),
      ok(rows),
    );
    const target = await read();
    expect(target.kind).toBe("channel");
    if (target.kind === "channel")
      expect(target.channel).not.toHaveProperty("privateAdmission");
    expect(fetchApi).toHaveBeenCalledTimes(4);
  }
});
test("failed or malformed discovery reads never downgrade a request to a direct join", async () => {
  for (const bad of [
    fail(403),
    Response.json({}, { status: 206 }),
    ok({ FeatureFlagDiscoverableChannels: true }),
    fail(401),
    fail(500),
    ok(null),
  ]) {
    await expect(
      fixture(
        ok(team),
        ok([member]),
        ok({ ...room, discoverable: true }),
        ok([]),
        bad,
      ).read(),
    ).rejects.toThrow();
  }
  await expect(
    fixture(
      ok(team),
      ok([member]),
      ok({ ...room, discoverable: "true" }),
      ok([]),
    ).read(),
  ).rejects.toThrow();
});

test("closing a link while reading the discovery setting cancels the destination", async () => {
  const { config, fetchApi } = fixture();
  const controller = new AbortController();
  const reason = new DOMException("Route closed", "AbortError");
  for (const response of [
    ok(team),
    ok([member]),
    ok({ ...room, discoverable: true }),
    ok([]),
  ])
    fetchApi.mockResolvedValueOnce(response);
  fetchApi.mockImplementationOnce(async (url, options) => {
    expect(String(url)).toMatch(/\/config\/client\?format=old$/);
    expect(options?.signal).toBe(controller.signal);
    controller.abort(reason);
    return ok({ FeatureFlagDiscoverableChannels: "true" });
  });
  await expect(
    readNamedChannelDestination(
      config,
      user,
      team.name,
      room.name,
      controller.signal,
    ),
  ).rejects.toBe(reason);
  expect(fetchApi).toHaveBeenCalledTimes(5);
});
