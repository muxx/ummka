import { afterEach, expect, test, vi } from "vitest";
import {
  ChannelsApi,
  Configuration,
  ResponseError,
} from "../../vendor/mattermost/index.js";
import * as directory from "./navigation-data.ts";
import * as profiles from "./visible-profiles.ts";
import * as configuration from "./workspace-server.ts";

afterEach(() => vi.restoreAllMocks());

import {
  accountDesktopUnread,
  desktopChannelUnread,
  dockLabel,
} from "./desktop-unread.ts";

test("the Dock tile combines accounts and gives mentions precedence", () => {
  const unread = { mentions: 0, unread: true };
  expect(dockLabel([])).toBeUndefined();
  expect(dockLabel([unread])).toBe("•");
  expect(
    dockLabel([
      unread,
      { mentions: 120, unread: true },
      { mentions: 3, unread: true },
    ]),
  ).toBe("123");
});
test("collapsed root counts exclude muted, archived and deactivated conversations", () => {
  const base = {
    channel: { deleteAt: 0, totalMsgCount: 51, totalMsgCountRoot: 21 },
    membership: {
      msgCount: 40,
      msgCountRoot: 19,
      mentionCount: 5,
      mentionCountRoot: 1,
    },
  };
  const rows = [
    base,
    { ...base, channel: { ...base.channel, deleteAt: 1 } },
    {
      ...base,
      membership: {
        ...base.membership,
        notifyProps: { markUnread: "mention" },
      },
    },
    { ...base, channel: { ...base.channel, type: "D", name: "old" } },
  ];
  expect(desktopChannelUnread(rows, "me", new Set(), true)).toEqual({
    mentions: 1,
    unread: true,
  });
  expect(desktopChannelUnread(rows, "me", new Set(), false)).toEqual({
    mentions: 5,
    unread: true,
  });
});

test("an account activity receipt removes and restores a direct mention without a channel event", async () => {
  const me = "a".repeat(26),
    peer = "b".repeat(26),
    team = "t".repeat(26),
    channelId = "c".repeat(26);
  vi.spyOn(directory, "loadAccountDirectory").mockResolvedValue({
    teams: [{ team: { id: team, name: "winter" } }],
    preferences: [],
  } as unknown as Awaited<ReturnType<typeof directory.loadAccountDirectory>>);
  const channel = {
    id: channelId,
    type: "D",
    name: me + "__" + peer,
    deleteAt: 0,
    totalMsgCount: 1,
    totalMsgCountRoot: 1,
  };
  const membership = {
    channelId,
    userId: me,
    mentionCount: 1,
    mentionCountRoot: 1,
    msgCount: 0,
    msgCountRoot: 0,
  };
  vi.spyOn(directory, "loadTeamDirectory").mockResolvedValue({
    teamId: team,
    channels: [{ channel, membership }],
    categories: [],
  });
  vi.spyOn(configuration, "loadWorkspaceConfiguration").mockResolvedValue({
    server: { collapsedThreads: "disabled" },
  } as unknown as Awaited<
    ReturnType<typeof configuration.loadWorkspaceConfiguration>
  >);
  let deleted = 0;
  vi.spyOn(profiles, "loadVisibleProfiles").mockImplementation(
    async () =>
      [{ id: peer, deleteAt: deleted }] as Awaited<
        ReturnType<typeof profiles.loadVisibleProfiles>
      >,
  );
  const signed = accountDesktopUnread(new Configuration(), me, {
    readFollowedThreadTotals: vi.fn(async () => ({
      totalUnreadThreads: 0,
      totalUnreadMentions: 0,
    })),
  } as unknown as Parameters<typeof accountDesktopUnread>[2]);
  const signal = new AbortController().signal;
  expect((await signed.read(null, signal)).mentions).toBe(1);
  const activity = { channels: [], threads: false, peers: true };
  deleted = 40;
  expect(await signed.read(activity, signal)).toMatchObject({
    mentions: 0,
    unread: false,
  });
  deleted = 0;
  expect((await signed.read(activity, signal)).mentions).toBe(1);
  expect(directory.loadTeamDirectory).toHaveBeenCalledOnce();
});

test("a full account refresh replaces the cached user thread mode", async () => {
  const me = "u".repeat(26);
  let mode = "on";
  vi.spyOn(directory, "loadAccountDirectory").mockImplementation(
    async () =>
      ({
        teams: [],
        preferences: [
          {
            userId: me,
            category: "display_settings",
            name: "collapsed_reply_threads",
            value: mode,
          },
        ],
      }) as unknown as Awaited<
        ReturnType<typeof directory.loadAccountDirectory>
      >,
  );
  vi.spyOn(configuration, "loadWorkspaceConfiguration").mockResolvedValue({
    server: { collapsedThreads: "default_on" },
  } as unknown as Awaited<
    ReturnType<typeof configuration.loadWorkspaceConfiguration>
  >);
  const unread = accountDesktopUnread(
    new Configuration(),
    me,
    {} as Parameters<typeof accountDesktopUnread>[2],
  );
  const signal = new AbortController().signal;
  expect((await unread.read(null, signal)).collapsed).toBe(true);
  mode = "off";
  expect((await unread.read(null, signal)).collapsed).toBe(false);
});

test("live delivery checks signed channel membership independently of the team unread directory", async () => {
  const userId = "a".repeat(26),
    teamId = "t".repeat(26),
    channelId = "c".repeat(26);
  vi.spyOn(directory, "loadAccountDirectory").mockResolvedValue({
    teams: [{ team: { id: teamId, name: "winter" } }],
    preferences: [],
  } as unknown as Awaited<ReturnType<typeof directory.loadAccountDirectory>>);
  vi.spyOn(configuration, "loadWorkspaceConfiguration").mockResolvedValue({
    server: { collapsedThreads: "disabled" },
  } as unknown as Awaited<
    ReturnType<typeof configuration.loadWorkspaceConfiguration>
  >);
  vi.spyOn(directory, "loadTeamDirectory").mockRejectedValue(
    Error("Unavailable"),
  );
  vi.spyOn(ChannelsApi.prototype, "getChannel").mockResolvedValue({
    id: channelId,
    teamId,
    deleteAt: 0,
    type: "P",
  });
  const membership = vi
    .spyOn(ChannelsApi.prototype, "getChannelMember")
    .mockResolvedValue({ channelId, userId, lastViewedAt: 125 });
  const signed = accountDesktopUnread(
    new Configuration(),
    userId,
    {} as Parameters<typeof accountDesktopUnread>[2],
  );
  const signal = new AbortController().signal;
  await expect(signed.read(null, signal)).rejects.toThrow("Unavailable");
  await expect(signed.context(channelId, signal)).resolves.toMatchObject({
    team: "winter",
    membership: { lastViewedAt: 125 },
  });
  let confirm!: () => void;
  const held = new Promise<void>((resolve) => {
    confirm = resolve;
  });
  membership.mockClear().mockImplementationOnce(async () => {
    await held;
    return { channelId, userId, lastViewedAt: 125 };
  });
  const checking = signed.context(channelId, signal);
  signed.invalidatePolicy();
  confirm();
  await expect(checking).resolves.toMatchObject({
    team: "winter",
    membership: { lastViewedAt: 125 },
  });
  expect(membership).toHaveBeenCalledOnce();
  const released = [vi.fn(), vi.fn()];
  const denied = released.map(
    (cancel) =>
      new ResponseError(
        new Response(new ReadableStream({ cancel }), { status: 404 }),
      ),
  );
  vi.mocked(ChannelsApi.prototype.getChannel).mockRejectedValueOnce(denied[0]);
  membership.mockRejectedValueOnce(denied[1]);
  await expect(signed.context(channelId, signal)).resolves.toBeNull();
  for (const cancel of released) expect(cancel).toHaveBeenCalledOnce();
  membership.mockRejectedValueOnce(Error("Cannot verify current membership"));
  await expect(signed.context(channelId, signal)).rejects.toThrow(
    "Cannot verify current membership",
  );
});

test("all five failed policy responses release their native bodies", async () => {
  const cancel = vi.fn();
  const fetchApi = vi.fn(
    async () => new Response(new ReadableStream({ cancel }), { status: 503 }),
  );
  const config = new Configuration({
    basePath: "https://winter.test/api/v4",
    fetchApi,
  });
  const signed = accountDesktopUnread(
    config,
    "u".repeat(26),
    {} as Parameters<typeof accountDesktopUnread>[2],
  );
  await expect(
    signed.read(null, new AbortController().signal),
  ).rejects.toBeInstanceOf(ResponseError);
  expect(fetchApi).toHaveBeenCalledTimes(5);
  await vi.waitFor(() => expect(cancel).toHaveBeenCalledTimes(5));
});
