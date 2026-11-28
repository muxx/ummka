import { expect, test, vi } from "vitest";
import { Configuration, ResponseError } from "../../vendor/mattermost/index.js";
import { readPrivateConversationRoster } from "./private-conversation-roster.ts";

const me = "m".repeat(26);
const room = "c".repeat(26);
const peer = "a".repeat(26);
const second = "b".repeat(26);
const channel = { id: room, type: "G", team_id: "", delete_at: 0 };
const member = (id: string) => ({ channel_id: room, user_id: id });
const user = (id: string) => ({ id, username: id, delete_at: 0 });

function fixture(...replies: unknown[]) {
  const fetchApi = vi.fn(
    async (_url: RequestInfo | URL, _init?: RequestInit) => {
      if (!replies.length) throw Error("Unexpected fixture request.");
      const next = replies.shift();
      return next instanceof Response ? next : Response.json(next);
    },
  );
  const config = new Configuration({
    basePath: "https://example.test/team",
    fetchApi,
  });
  return { config, fetchApi };
}

test("self notes have one membership and need no profile read", async () => {
  const { config, fetchApi } = fixture({ ...channel, type: "D" }, [member(me)]);
  expect(await readPrivateConversationRoster(config, me, room)).toEqual({
    kind: "D",
    profiles: [],
  });
  expect(fetchApi.mock.calls.map(([url]) => url)).toEqual([
    `https://example.test/team/api/v4/channels/${room}`,
    `https://example.test/team/api/v4/channels/${room}/members?page=0&per_page=9`,
  ]);
});

test("a current group keeps inactive and visible remote members, even outside the candidate directory", async () => {
  const { config, fetchApi } = fixture(
    channel,
    [member(peer), member(me), member(second)],
    [
      {
        ...user(second),
        remote_id: "r".repeat(26),
        props: { RemoteUsername: "teammate@remote" },
      },
      { ...user(peer), delete_at: 100 },
    ],
  );
  const result = await readPrivateConversationRoster(config, me, room);
  expect(result.kind).toBe("G");
  expect(
    result.profiles.map(({ id, deleteAt, remoteUsername }) => ({
      id,
      deleteAt,
      remoteUsername,
    })),
  ).toEqual([
    { id: second, deleteAt: 0, remoteUsername: "teammate@remote" },
    { id: peer, deleteAt: 100, remoteUsername: "" },
  ]);
  expect(fetchApi).toHaveBeenCalledTimes(3);
  expect(fetchApi.mock.lastCall?.[1]?.body).toEqual(
    JSON.stringify([peer, second]),
  );
});

test("a G after permanent account removal can have only two current members", async () => {
  const { config } = fixture(channel, [member(me), member(peer)], [user(peer)]);
  expect(
    (await readPrivateConversationRoster(config, me, room)).profiles.map(
      ({ id }) => id,
    ),
  ).toEqual([peer]);
});

test("all eight members of the largest group fit into one request", async () => {
  const ids = ["a", "b", "c", "d", "e", "f", "g"].map((initial) =>
    initial.repeat(26),
  );
  const { config, fetchApi } = fixture(
    channel,
    [...ids, me].map(member),
    ids.map(user),
  );
  expect(
    (await readPrivateConversationRoster(config, me, room)).profiles,
  ).toHaveLength(7);
  expect(fetchApi).toHaveBeenCalledTimes(3);
});

test.each([
  [channel, []],
  [channel, [member(peer)]],
  [channel, [member(me), member(me)]],
  [channel, [member(me), member("short")]],
  [channel, [member(me), { ...member(peer), channel_id: second }]],
  [
    channel,
    Array.from("abcdefghi", (key) => member(key.repeat(26))).concat(member(me)),
  ],
  [{ ...channel, type: "D" }, [member(me), member(peer), member(second)]],
])(
  "rejects an incomplete or mismatched roster before loading profiles",
  async (metadata, rows) => {
    const { config, fetchApi } = fixture(metadata, rows);
    await expect(
      readPrivateConversationRoster(config, me, room),
    ).rejects.toThrow();
    expect(fetchApi).toHaveBeenCalledTimes(2);
  },
);

test.each([
  { type: "O" },
  { type: "P" },
  { team_id: peer },
  { delete_at: 100 },
  { id: peer },
])("rejects a foreign, converted or archived channel %j", async (change) => {
  const { config, fetchApi } = fixture({ ...channel, ...change });
  await expect(
    readPrivateConversationRoster(config, me, room),
  ).rejects.toThrow();
  expect(fetchApi).toHaveBeenCalledTimes(1);
});

test("a missing profile cannot silently reduce the selected group", async () => {
  const { config } = fixture(channel, [me, peer, second].map(member), [
    user(second),
  ]);
  await expect(readPrivateConversationRoster(config, me, room)).rejects.toThrow(
    /incomplete/i,
  );
});

test.each([401, 403, 404])(
  "preserves the server's HTTP %d error",
  async (status) => {
    const { config } = fixture(channel, Response.json({}, { status }));
    await expect(
      readPrivateConversationRoster(config, me, room),
    ).rejects.toMatchObject({
      constructor: ResponseError,
      response: { status },
    });
  },
);

test("cancelling between membership and profiles never requests names", async () => {
  const control = new AbortController();
  const { config, fetchApi } = fixture(channel);
  fetchApi
    .mockImplementationOnce(async () => Response.json(channel))
    .mockImplementationOnce(async () => {
      control.abort("channel changed");
      return Response.json([member(me), member(peer)]);
    });
  await expect(
    readPrivateConversationRoster(config, me, room, control.signal),
  ).rejects.toBe("channel changed");
  expect(fetchApi).toHaveBeenCalledTimes(2);
});
