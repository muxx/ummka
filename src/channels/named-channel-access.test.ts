import { expect, test, vi } from "vitest";
import { namedChannelNavigation } from "./named-channel-navigation.ts";

type Account = Parameters<typeof namedChannelNavigation>[0];
type Refresh = Parameters<typeof namedChannelNavigation>[2];
const signal = new AbortController().signal;
const team = { id: "t".repeat(26), name: "polar", displayName: "Polar" };
const room = {
  id: "c".repeat(26),
  name: "release",
  displayName: "Release",
  type: "P",
  membership: "absent",
  archived: false,
  privateAdmission: "request",
} as const;
const row = {
  id: "r".repeat(26),
  channelId: room.id,
  userId: "u".repeat(26),
  message: "On call",
  status: "pending",
  denialReason: "",
  createAt: 1,
  updateAt: 1,
  reviewedBy: "",
  reviewedAt: 0,
} as const;
const submit = { kind: "submit", message: row.message } as const;
function setup(postId: string | null = null) {
  const initial = { kind: "channel", team, channel: room, postId } as const;
  const refresh = vi.fn<Refresh>().mockResolvedValue(initial);
  const account = {
    readOwnChannelJoinRequest: vi
      .fn<Account["readOwnChannelJoinRequest"]>()
      .mockResolvedValue(null),
    submitOwnChannelJoinRequest: vi
      .fn<Account["submitOwnChannelJoinRequest"]>()
      .mockResolvedValue({ kind: "pending", request: row }),
    withdrawOwnChannelJoinRequest: vi
      .fn<Account["withdrawOwnChannelJoinRequest"]>()
      .mockResolvedValue({
        kind: "withdrawn",
        request: { ...row, status: "withdrawn", message: "" },
      }),
    readPostAnchor: vi.fn<Account["readPostAnchor"]>(),
    readFileAnchor: vi.fn<Account["readFileAnchor"]>(),
    readPostDestination: vi
      .fn<Account["readPostDestination"]>()
      .mockResolvedValue({
        postId: postId ?? "",
        team: { id: team.id, kind: "O", displayName: "Polar", joined: true },
        channel: {
          id: room.id,
          kind: "P",
          displayName: "Release",
          joined: false,
        },
      }),
  };
  return {
    account,
    refresh,
    initial,
    route: namedChannelNavigation(account, postId, refresh),
  };
}
test("reads the pending request, revalidates before submit and withdraw, and never reads a pending member's message", async () => {
  const { account, route, refresh } = setup("p".repeat(26));
  expect(await route.inspect(signal)).toMatchObject({
    kind: "requestAccess",
    channelId: room.id,
    pending: null,
  });
  expect(await route.changeRequest(submit, signal)).toMatchObject({
    kind: "requestAccess",
    pending: row,
  });
  account.readOwnChannelJoinRequest.mockResolvedValue(row);
  expect(await route.changeRequest(submit, signal)).toMatchObject({
    kind: "requestAccess",
    pending: row,
  });
  expect(
    await route.changeRequest(
      { kind: "withdraw", requestId: "another" },
      signal,
    ),
  ).toMatchObject({ kind: "requestAccess", pending: row });
  expect(account.withdrawOwnChannelJoinRequest).not.toHaveBeenCalled();
  expect(
    await route.changeRequest({ kind: "withdraw", requestId: row.id }, signal),
  ).toMatchObject({ kind: "requestAccess", pending: null });
  expect(account.submitOwnChannelJoinRequest).toHaveBeenCalledExactlyOnceWith(
    room.id,
    row.message,
    signal,
  );
  expect(account.withdrawOwnChannelJoinRequest).toHaveBeenCalledExactlyOnceWith(
    room.id,
    signal,
  );
  expect(refresh).toHaveBeenCalledTimes(5);
  expect(account.readPostDestination).toHaveBeenCalledTimes(5);
  expect(account.readPostAnchor).not.toHaveBeenCalled();
});
test("a different linked post or renamed channel cannot receive a request", async () => {
  const { account, route, refresh, initial } = setup("p".repeat(26));
  account.readPostDestination.mockResolvedValueOnce({
    postId: "p".repeat(26),
    team: { id: team.id, kind: "O", displayName: "Polar", joined: true },
    channel: {
      id: "z".repeat(26),
      kind: "P",
      displayName: "Other",
      joined: false,
    },
  });
  expect(await route.inspect(signal)).toEqual({ kind: "unavailable" });
  expect(account.readOwnChannelJoinRequest).not.toHaveBeenCalled();
  refresh.mockResolvedValue({
    ...initial,
    channel: { ...room, id: "z".repeat(26) },
  });
  expect(await route.changeRequest(submit, signal)).toEqual({
    kind: "destinationChanged",
  });
  expect(account.submitOwnChannelJoinRequest).not.toHaveBeenCalled();
});
test.each([true, false])(
  "immediate approval opens only after the same membership is visible (%s)",
  async (joined) => {
    const { account, refresh, initial, route } = setup();
    await route.inspect(signal);
    refresh.mockResolvedValueOnce(initial).mockResolvedValue({
      ...initial,
      channel: { ...room, membership: joined ? "member" : "absent" },
    });
    account.submitOwnChannelJoinRequest.mockResolvedValue({ kind: "approved" });
    expect(await route.changeRequest(submit, signal)).toEqual({
      kind: "requestApproved",
    });
    expect(await route.inspectDestination(signal)).toMatchObject(
      joined
        ? { kind: "channelReady", teamId: team.id, channelId: room.id }
        : { kind: "requestAccess", teamId: team.id, channelId: room.id },
    );
  },
);
test("an uncertain write can be checked with a read and a later abort issues no mutation", async () => {
  const { account, route } = setup();
  await route.inspect(signal);
  account.submitOwnChannelJoinRequest.mockResolvedValue({
    kind: "unconfirmed",
  });
  expect(await route.changeRequest(submit, signal)).toEqual({
    kind: "requestFailed",
    result: { kind: "unconfirmed" },
  });
  account.readOwnChannelJoinRequest.mockResolvedValue(row);
  expect(await route.inspect(signal)).toMatchObject({
    kind: "requestAccess",
    pending: row,
  });
  expect(account.submitOwnChannelJoinRequest).toHaveBeenCalledTimes(1);
  const stop = new AbortController();
  account.readOwnChannelJoinRequest.mockImplementationOnce(async () => {
    stop.abort();
    return row;
  });
  await expect(
    route.changeRequest({ kind: "withdraw", requestId: row.id }, stop.signal),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(account.withdrawOwnChannelJoinRequest).not.toHaveBeenCalled();
});
