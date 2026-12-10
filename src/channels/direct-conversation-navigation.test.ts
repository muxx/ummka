import { expect, test, vi } from "vitest";
import { ResponseError } from "../../vendor/mattermost/index.js";
import { channelProfile } from "../mattermost/channel-profiles.ts";
import { directConversationNavigation } from "./direct-conversation-navigation.ts";

type Account = Parameters<typeof directConversationNavigation>[0];
const me = "z".repeat(26);
const peer = "a".repeat(26);
const other = "b".repeat(26);
const dm = "d".repeat(26);
const team = { id: "t".repeat(26), name: "polar", displayName: "Polar" };
const postId = "p".repeat(26);
const rootId = "r".repeat(26);
const target = { kind: "username", name: "polar-bear" } as const;
const profile = channelProfile({ id: peer, username: target.name });
const signal = new AbortController().signal;
const unavailable = { kind: "unavailable" };

function row(member = peer) {
  return {
    channel: {
      id: dm,
      teamId: "",
      type: "D",
      deleteAt: 0,
      name: [me, member].sort().join("__"),
    },
    membership: { userId: me, channelId: dm },
  };
}
const directory = { teamId: team.id, channels: [row()], categories: [] };
const destination = {
  postId,
  team: null,
  channel: { id: dm, kind: "D", joined: true, displayName: "" },
} as const;
function fixture() {
  return {
    readLinkTeamDestination: vi
      .fn<Account["readLinkTeamDestination"]>()
      .mockResolvedValue({ kind: "joined-team", team }),
    readConversationRecipient: vi
      .fn<Account["readConversationRecipient"]>()
      .mockResolvedValue(profile),
    readTeamDirectory: vi
      .fn<Account["readTeamDirectory"]>()
      .mockResolvedValue(directory),
    openRecipientConversation: vi
      .fn<Account["openRecipientConversation"]>()
      .mockResolvedValue({ kind: "applied", channelKind: "D", channelId: dm }),
    readPostDestination: vi
      .fn<Account["readPostDestination"]>()
      .mockResolvedValue(destination),
    readFileAnchor: vi.fn<Account["readFileAnchor"]>(),
    readPostAnchor: vi.fn<Account["readPostAnchor"]>().mockResolvedValue({
      postId,
      channelId: dm,
      rootId,
      post: {
        id: postId,
        channelId: dm,
        rootId,
        userId: peer,
        createAt: 101,
        updateAt: 101,
        editAt: 0,
        type: "",
        message: "Reply",
        messageSource: null,
        hashtags: "",
        isPinned: false,
      },
    }),
  };
}
function navigation(
  account: Account,
  id: string | null = null,
  known?: string,
) {
  return directConversationNavigation(
    account,
    me,
    team.name,
    target,
    id,
    {},
    known,
  );
}

test.each([peer, me])(
  "opens the exact joined pair, including hidden and self conversations (%s)",
  async (recipient) => {
    const account = fixture();
    account.readConversationRecipient.mockResolvedValue({
      ...profile,
      id: recipient,
    });
    account.readTeamDirectory.mockResolvedValue({
      ...directory,
      channels: [row(recipient)],
    });
    const address = { kind: "user-id", id: recipient } as const;
    expect(
      await directConversationNavigation(
        account,
        me,
        team.name,
        address,
        null,
        {},
        dm,
      ).inspectDestination(signal),
    ).toEqual({
      kind: "channelReady",
      teamId: team.id,
      channelId: dm,
    });
    expect(account.readLinkTeamDestination).toHaveBeenCalledExactlyOnceWith(
      team.name,
      signal,
    );
    expect(account.readConversationRecipient).toHaveBeenCalledExactlyOnceWith(
      address,
      signal,
    );
    expect(account.readTeamDirectory).toHaveBeenCalledExactlyOnceWith(
      team.id,
      signal,
    );
    expect(account.openRecipientConversation).not.toHaveBeenCalled();
    expect(account.readPostDestination).not.toHaveBeenCalled();
  },
);

test("only a bare unbound address can open a new destination", async () => {
  const account = fixture();
  account.readTeamDirectory.mockResolvedValue({
    ...directory,
    channels: [row(other)],
  });
  for (const route of [
    navigation(account, postId),
    navigation(account, null, dm),
  ]) {
    expect(await route.inspectDestination(signal)).toEqual(unavailable);
  }
  expect(account.openRecipientConversation).not.toHaveBeenCalled();
  expect(account.readPostDestination).toHaveBeenCalledExactlyOnceWith(
    postId,
    signal,
  );
  expect(await navigation(account).inspectDestination(signal)).toEqual({
    kind: "channelReady",
    teamId: team.id,
    channelId: dm,
  });
  expect(account.openRecipientConversation).toHaveBeenCalledExactlyOnceWith(
    [peer],
    signal,
  );
});

test.each([
  { kind: "unauthorized" },
  { kind: "unconfirmed" },
  {
    kind: "refused",
    refusal: { status: 403, code: "forbidden", message: null },
  },
] as const)(
  "a %s write has no hidden retries, including simultaneous inspection",
  async (result) => {
    const account = fixture();
    account.readTeamDirectory.mockResolvedValue({ ...directory, channels: [] });
    account.openRecipientConversation.mockResolvedValue(result);
    const route = navigation(account);
    expect(
      await Promise.all([
        route.inspectDestination(signal),
        route.inspectDestination(signal),
      ]),
    ).toEqual([
      { kind: "directFailed", result },
      { kind: "directFailed", result },
    ]);
    expect(await route.inspectDestination(signal)).toEqual({
      kind: "directFailed",
      result,
    });
    expect(account.openRecipientConversation).toHaveBeenCalledExactlyOnceWith(
      [peer],
      signal,
    );
    await navigation(account).inspectDestination(signal);
    expect(account.openRecipientConversation).toHaveBeenCalledTimes(2);
  },
);

test("the scoped read confirms both participants, destination, and membership before reading the exact reply", async () => {
  const account = fixture();
  expect(
    await navigation(account, postId, dm).inspectDestination(signal),
  ).toMatchObject({
    kind: "ready",
    channelId: dm,
    teamId: team.id,
    rootId,
    postId,
    post: { id: postId },
  });
  expect(account.readConversationRecipient).toHaveBeenCalledBefore(
    account.readTeamDirectory,
  );
  expect(account.readPostDestination).toHaveBeenCalledBefore(
    account.readConversationRecipient,
  );
  expect(account.readTeamDirectory).toHaveBeenCalledBefore(
    account.readPostAnchor,
  );
  expect(account.readPostAnchor).toHaveBeenCalledExactlyOnceWith(
    postId,
    signal,
    dm,
  );
  expect(account.openRecipientConversation).not.toHaveBeenCalled();
});

test("a foreign participant, archived pair, or changed known channel stops before reading the body", async () => {
  for (const [record, expected] of [
    [row(other), unavailable],
    [{ ...row(), channel: { ...row().channel, deleteAt: 42 } }, unavailable],
    [{ ...row(), channel: { ...row().channel, type: "G" } }, unavailable],
    [{ ...row(), channel: { ...row().channel, id: other } }, unavailable],
  ] as const) {
    const account = fixture();
    account.readTeamDirectory.mockResolvedValue({
      ...directory,
      channels: [record],
    });
    expect(
      await navigation(account, postId, dm).inspectDestination(signal),
    ).toEqual(expected);
    expect(account.readPostDestination).toHaveBeenCalledExactlyOnceWith(
      postId,
      signal,
    );
    expect(account.readPostAnchor).not.toHaveBeenCalled();
    expect(account.openRecipientConversation).not.toHaveBeenCalled();
  }
});

test("foreign post destinations and revoked membership never read the body", async () => {
  for (const channel of [
    { ...destination.channel, id: other },
    { ...destination.channel, kind: "G" as const },
    { ...destination.channel, joined: false },
  ]) {
    const account = fixture();
    account.readPostDestination.mockResolvedValue({ ...destination, channel });
    expect(
      await navigation(account, postId).inspectDestination(signal),
    ).toEqual(unavailable);
    expect(account.readPostAnchor).not.toHaveBeenCalled();
    expect(account.openRecipientConversation).not.toHaveBeenCalled();
  }
});

test("rechecks the team and recipient identities across the consent boundary", async () => {
  for (const replacement of ["team", "profile", "hidden"]) {
    const account = fixture();
    account.readLinkTeamDestination.mockResolvedValueOnce({
      kind: "join-team",
      team,
    });
    const route = navigation(account);
    expect(await route.inspectDestination(signal)).toEqual({
      kind: "joinTeam",
      team,
      channel: null,
    });
    expect(account.readTeamDirectory).not.toHaveBeenCalled();
    if (replacement === "team")
      account.readLinkTeamDestination.mockResolvedValue({
        kind: "joined-team",
        team: { ...team, id: other },
      });
    else
      account.readConversationRecipient.mockResolvedValue(
        replacement === "hidden" ? null : { ...profile, id: other },
      );
    expect(await route.inspectDestination(signal)).toEqual(
      replacement === "hidden" ? unavailable : { kind: "destinationChanged" },
    );
    expect(account.openRecipientConversation).not.toHaveBeenCalled();
    expect(account.readTeamDirectory).not.toHaveBeenCalled();
  }
});

test("a scoped link into an unjoined team never asks to join or creates a DM", async () => {
  const account = fixture();
  account.readLinkTeamDestination.mockResolvedValue({
    kind: "join-team",
    team,
  });
  expect(await navigation(account, postId).inspectDestination(signal)).toEqual(
    unavailable,
  );
  expect(account.readConversationRecipient).not.toHaveBeenCalled();
  expect(account.openRecipientConversation).not.toHaveBeenCalled();
  expect(account.readPostDestination).not.toHaveBeenCalled();
});

test.each([401, 403, 404, 503])(
  "directory HTTP %d prevents a write",
  async (status) => {
    const account = fixture();
    const error = new ResponseError(
      new Response(null, { status }),
      "Directory error",
    );
    account.readTeamDirectory.mockRejectedValue(error);
    const attempt = navigation(account).inspectDestination(signal);
    if (status === 403 || status === 404)
      await expect(attempt).resolves.toEqual(unavailable);
    else await expect(attempt).rejects.toBe(error);
    expect(account.openRecipientConversation).not.toHaveBeenCalled();
  },
);

test("changing the account while reading its directory prevents further work", async () => {
  const account = fixture(),
    life = new AbortController();
  account.readTeamDirectory.mockImplementation(async () => {
    life.abort("account closed");
    return { ...directory, channels: [] };
  });
  await expect(
    navigation(account).inspectDestination(life.signal),
  ).rejects.toBe("account closed");
  expect(account.openRecipientConversation).not.toHaveBeenCalled();
  expect(account.readPostAnchor).not.toHaveBeenCalled();
});
