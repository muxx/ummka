import { expect, test, vi } from "vitest";
import { ChannelsApi, Configuration } from "../../vendor/mattermost/index.js";
import {
  changeChannelMember,
  readChannelMemberState,
} from "./channel-membership-write.ts";

const address = { channelId: "c".repeat(26), userId: "p".repeat(26) };
const actor = "a".repeat(26);
const member = {
  channel_id: address.channelId,
  user_id: address.userId,
  scheme_user: true,
  scheme_guest: false,
};
function setup() {
  const fetchApi = vi.fn<typeof fetch>();
  const channels = new ChannelsApi(
    new Configuration({ basePath: "https://fixture.test/team", fetchApi }),
  );
  return { channels, fetchApi };
}

test("confirms another user's add and removal with the existing endpoints", async () => {
  const { channels, fetchApi } = setup();
  fetchApi
    .mockResolvedValueOnce(Response.json(member, { status: 201 }))
    .mockResolvedValueOnce(Response.json({ status: "OK" }));
  await expect(
    changeChannelMember(channels, actor, address, { kind: "add" }),
  ).resolves.toEqual({ kind: "applied" });
  await expect(
    changeChannelMember(channels, actor, address, { kind: "remove" }),
  ).resolves.toEqual({ kind: "applied" });
  expect(
    fetchApi.mock.calls.map(([url, init]) => [String(url), init?.method]),
  ).toEqual([
    [
      `https://fixture.test/team/api/v4/channels/${address.channelId}/members`,
      "POST",
    ],
    [
      `https://fixture.test/team/api/v4/channels/${address.channelId}/members/${address.userId}`,
      "DELETE",
    ],
  ]);
});

test("changes the admin flag after reading the addressed channel member", async () => {
  const { channels, fetchApi } = setup();
  fetchApi
    .mockResolvedValueOnce(Response.json(member))
    .mockResolvedValueOnce(Response.json({ status: "OK" }));
  await expect(
    changeChannelMember(channels, actor, address, {
      kind: "role",
      admin: true,
    }),
  ).resolves.toEqual({ kind: "applied" });
  expect(fetchApi).toHaveBeenLastCalledWith(
    `https://fixture.test/team/api/v4/channels/${address.channelId}/members/${address.userId}/schemeRoles`,
    expect.objectContaining({
      method: "PUT",
      body: '{"scheme_admin":true,"scheme_user":true}',
    }),
  );
});

test("keeps the role write addressed to the member checked before selection changes", async () => {
  const { channels, fetchApi } = setup();
  const selected = { ...address };
  const { promise: check, resolve } = Promise.withResolvers<Response>();
  fetchApi
    .mockReturnValueOnce(check)
    .mockResolvedValueOnce(Response.json({ status: "OK" }));
  const write = changeChannelMember(channels, actor, selected, {
    kind: "role",
    admin: true,
  });
  await vi.waitFor(() => expect(fetchApi).toHaveBeenCalledOnce());
  selected.userId = "q".repeat(26);
  selected.channelId = "d".repeat(26);
  resolve(Response.json(member));
  await expect(write).resolves.toEqual({ kind: "applied" });
  const memberUrl = `https://fixture.test/team/api/v4/channels/${address.channelId}/members/${address.userId}`;
  expect(
    fetchApi.mock.calls.map(([url, init]) => [String(url), init?.method]),
  ).toEqual([
    [memberUrl, "GET"],
    [`${memberUrl}/schemeRoles`, "PUT"],
  ]);
});

test.each([
  { scheme_guest: true },
  { scheme_guest: "true" },
  { scheme_guest: undefined },
  { scheme_user: false },
  { user_id: actor },
])(
  "makes no role write when membership cannot identify a regular participant (%j)",
  async (changes) => {
    const { channels, fetchApi } = setup();
    fetchApi.mockResolvedValueOnce(Response.json({ ...member, ...changes }));
    await expect(
      changeChannelMember(channels, actor, address, {
        kind: "role",
        admin: true,
      }),
    ).resolves.toEqual({ kind: "unconfirmed" });
    expect(fetchApi).toHaveBeenCalledOnce();
  },
);

test("checks exact membership after a lost response and distinguishes denial from absence", async () => {
  const { channels, fetchApi } = setup();
  fetchApi
    .mockResolvedValueOnce(Response.json({ ...member, scheme_admin: true }))
    .mockResolvedValueOnce(
      Response.json(
        {
          id: "app.channel.get_member.missing.app_error",
          status_code: 404,
        },
        { status: 404 },
      ),
    )
    .mockResolvedValueOnce(
      new Response("<html>Not found</html>", { status: 404 }),
    )
    .mockResolvedValueOnce(Response.json({}, { status: 403 }))
    .mockResolvedValueOnce(Response.json({ ...member, user_id: actor }));
  await expect(readChannelMemberState(channels, address)).resolves.toEqual({
    kind: "member",
    admin: true,
  });
  await expect(readChannelMemberState(channels, address)).resolves.toEqual({
    kind: "absent",
  });
  await expect(readChannelMemberState(channels, address)).rejects.toMatchObject(
    {
      response: { status: 404 },
    },
  );
  await expect(readChannelMemberState(channels, address)).rejects.toMatchObject(
    {
      response: { status: 403 },
    },
  );
  await expect(readChannelMemberState(channels, address)).rejects.toThrow(
    "different channel member",
  );
});

test("keeps a confirmed false role distinct from missing or malformed role fields", async () => {
  const { channels, fetchApi } = setup();
  fetchApi
    .mockResolvedValueOnce(Response.json({ ...member, scheme_admin: false }))
    .mockResolvedValueOnce(Response.json(member))
    .mockResolvedValueOnce(Response.json({ ...member, scheme_admin: "false" }));
  await expect(readChannelMemberState(channels, address)).resolves.toEqual({
    kind: "member",
    admin: false,
  });
  for (let i = 0; i < 2; i++)
    await expect(readChannelMemberState(channels, address)).rejects.toThrow(
      "did not confirm",
    );
});

test("does not interpret HTTP 202 as a confirmed channel membership", async () => {
  const { channels, fetchApi } = setup();
  fetchApi.mockImplementation(() =>
    Promise.resolve(
      Response.json(
        {
          ...member,
          scheme_admin: false,
        },
        { status: 202 },
      ),
    ),
  );
  await expect(readChannelMemberState(channels, address)).rejects.toThrow(
    "did not confirm",
  );
  await expect(
    changeChannelMember(channels, actor, address, {
      kind: "role",
      admin: true,
    }),
  ).resolves.toEqual({ kind: "unconfirmed" });
  expect(fetchApi.mock.calls.map(([, options]) => options?.method)).toEqual([
    "GET",
    "GET",
  ]);
});
