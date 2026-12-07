import { invoke } from "@tauri-apps/api/core";
import { beforeEach, expect, test, vi } from "vitest";
import { Configuration } from "../../vendor/mattermost/index.js";
import {
  accountMembership,
  reconcileChannelMembership,
} from "./account-membership.ts";
import { createChannelMembershipChanges } from "./channel-membership-changes.ts";
import type { MembershipChange } from "./own-membership.ts";
import { projectTeamSidebar } from "./team-sidebar.ts";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const ipc = vi.mocked(invoke);
const userId = "u".repeat(26),
  id = "c".repeat(26),
  teamId = "t".repeat(26),
  rid = 31;
const target = { kind: "channel", id, teamId } as const;
const begin = "begin_channel_membership_change",
  apply = "apply_channel_membership_change",
  release = "release_channel_membership_change";
beforeEach(() => ipc.mockReset());
function response(change: MembershipChange) {
  return change === "join"
    ? Response.json({ channel_id: id, user_id: userId }, { status: 201 })
    : Response.json({ status: "OK" });
}
function fixture(change: MembershipChange = "join") {
  const fetchApi = vi.fn<typeof fetch>(async () => response(change));
  const lifetime = new AbortController();
  const changes = createChannelMembershipChanges();
  const notice = vi.fn();
  const write = accountMembership(
    new Configuration({ basePath: "https://example.test/prefix", fetchApi }),
    rid,
    userId,
    (read, signal) =>
      read(
        signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal,
      ),
    changes,
    notice,
  );
  return { write, fetchApi, lifetime, changes, notice };
}
test.each(["join", "leave"] as const)(
  "untracked %s preserves the ordinary server operation and applies no local change",
  async (change) => {
    ipc.mockResolvedValueOnce(null);
    const { write, fetchApi } = fixture(change);
    expect(await write(target, change)).toEqual({
      kind: "applied",
      local: "notTracked",
    });
    expect(ipc).toHaveBeenCalledExactlyOnceWith(begin, {
      rid,
      teamId,
      channelId: id,
      change,
    });
    expect(fetchApi).toHaveBeenCalledOnce();
    expect(fetchApi.mock.calls[0]?.[0]).toBe(
      "https://example.test/prefix/api/v4/channels/" +
        id +
        "/members" +
        (change === "leave" ? "/" + userId : ""),
    );
  },
);
test("a leave from a channel's former team stops before the Mattermost write", async () => {
  const { write, fetchApi } = fixture("leave");
  ipc.mockRejectedValueOnce("invalid_directory");
  await expect(write(target, "leave")).rejects.toBe("invalid_directory");
  expect(fetchApi).not.toHaveBeenCalled();
  expect(ipc).toHaveBeenCalledExactlyOnceWith(begin, {
    rid,
    teamId,
    channelId: id,
    change: "leave",
  });
});
test("a failed preparation or an aborted route sends no mutation", async () => {
  const { write, fetchApi } = fixture();
  ipc.mockRejectedValueOnce("history_storage_unavailable");
  await expect(write(target, "join")).rejects.toBe(
    "history_storage_unavailable",
  );
  const route = new AbortController();
  ipc
    .mockImplementationOnce(async () => {
      route.abort("closed route");
      return 12;
    })
    .mockResolvedValueOnce(undefined);
  await expect(write(target, "join", route.signal)).rejects.toBe(
    "closed route",
  );
  expect(ipc).toHaveBeenLastCalledWith(release, { rid, receipt: 12 });
  expect(fetchApi).not.toHaveBeenCalled();
});
test("refusal, lost response or retirement before acknowledgement releases the receipt without applying it", async () => {
  for (const status of [403, 503, 200]) {
    ipc.mockReset().mockResolvedValueOnce(90).mockResolvedValueOnce(undefined);
    const { write, fetchApi, lifetime } = fixture("leave");
    fetchApi.mockImplementationOnce(async () => {
      if (status === 200) lifetime.abort("session_unavailable");
      return status === 200
        ? response("leave")
        : Response.json(
            { id: "fixture.error", message: "denied", status_code: status },
            { status },
          );
    });
    const operation = write(target, "leave");
    if (status === 200)
      await expect(operation).rejects.toBe("session_unavailable");
    else
      expect((await operation).kind).toBe(
        status === 403 ? "refused" : "unconfirmed",
      );
    expect(ipc.mock.calls.map(([command]) => command)).toEqual([
      begin,
      release,
    ]);
    expect(fetchApi).toHaveBeenCalledOnce();
  }
});
test.each(["join", "leave"] as const)(
  "confirmed %s retries only the original SQLite receipt",
  async (change) => {
    ipc
      .mockResolvedValueOnce(0)
      .mockRejectedValueOnce("history_storage_unavailable");
    const { write, fetchApi, notice } = fixture(change);
    const result = await write(target, change);
    expect(notice).not.toHaveBeenCalled();
    if (result.kind !== "localPending")
      throw Error("Expected a pending device update");
    ipc.mockRejectedValueOnce("history_storage_unavailable");
    expect(await result.retryLocal()).toBe(result);
    ipc.mockResolvedValueOnce(true).mockResolvedValueOnce(undefined);
    const first = result.retryLocal();
    expect(result.retryLocal()).toBe(first);
    await expect(first).resolves.toEqual({ kind: "applied" });
    await result.release();
    await expect(result.retryLocal()).rejects.toBe("unknown_membership_change");
    expect(notice).toHaveBeenCalledExactlyOnceWith(id, {
      kind: change === "join" ? "joined" : "left",
    });
    expect(fetchApi).toHaveBeenCalledOnce();
    expect(ipc.mock.calls).toEqual([
      [begin, { rid, teamId, channelId: id, change }],
      ...[apply, apply, apply, release].map((name) => [
        name,
        { rid, receipt: 0 },
      ]),
    ]);
  },
);
test.each(["abort", "close", "release"] as const)(
  "abandoning a pending device update by %s releases it once",
  async (how) => {
    ipc
      .mockResolvedValueOnce(42)
      .mockRejectedValueOnce("history_storage_unavailable")
      .mockResolvedValueOnce(undefined);
    const { write, fetchApi, lifetime } = fixture();
    const route = new AbortController();
    const result = await write(target, "join", route.signal);
    if (result.kind !== "localPending")
      throw Error("Expected a pending device update");
    if (how === "abort") route.abort("route update");
    if (how === "close") lifetime.abort("session_unavailable");
    await result.release();
    await expect(result.retryLocal()).rejects.toBe(
      how === "release"
        ? "unknown_membership_change"
        : how === "abort"
          ? "route update"
          : "session_unavailable",
    );
    expect(ipc.mock.calls.map(([command]) => command)).toEqual([
      begin,
      apply,
      release,
    ]);
    expect(fetchApi).toHaveBeenCalledOnce();
  },
);
test.each(["join", "leave"] as const)(
  "a newer device attempt wins even when the earlier %s is acknowledged last",
  async (earlier) => {
    const latest = earlier === "join" ? "leave" : "join";
    const { write, fetchApi } = fixture();
    let count = 0;
    ipc.mockImplementation(async (name, args) => {
      if (name === begin) return ++count;
      if (name === apply)
        return (args as { receipt: number }).receipt === count;
    });
    let ack!: (response: Response) => void;
    fetchApi
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            ack = resolve;
          }),
      )
      .mockResolvedValueOnce(response(latest));
    const first = write(target, earlier);
    await vi.waitFor(() => expect(fetchApi).toHaveBeenCalledOnce());
    expect(await write(target, latest)).toEqual({ kind: "applied" });
    ack(response(earlier));
    expect(await first).toEqual({ kind: "superseded" });
    expect(fetchApi).toHaveBeenCalledTimes(2);
    expect(ipc.mock.calls.filter(([name]) => name === release)).toEqual([
      [release, { rid, receipt: 2 }],
      [release, { rid, receipt: 1 }],
    ]);
  },
);

test("a changed caller object cannot redirect a pending write to a channel with another receipt", async () => {
  const { write, fetchApi } = fixture("leave");
  const targetCopy = { ...target };
  let prepared!: (value: number) => void;
  ipc
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          prepared = resolve;
        }),
    )
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce(undefined);
  const operation = write(targetCopy, "leave");
  targetCopy.id = "s".repeat(26);
  targetCopy.teamId = "a".repeat(26);
  prepared(23);
  await expect(operation).resolves.toEqual({ kind: "applied" });
  expect(ipc.mock.calls[0]).toEqual([
    begin,
    { rid, teamId, channelId: id, change: "leave" },
  ]);
  expect(fetchApi.mock.calls[0]?.[0]).toBe(
    `https://example.test/prefix/api/v4/channels/${id}/members/${userId}`,
  );
});

test.each(["member", "absent", "superseded"] as const)(
  "reconciles a rejoin only from a new signed observation (%s)",
  async (answer) => {
    const fetchApi = vi.fn<typeof fetch>(async () =>
      Response.json(
        answer === "absent" ? [] : [{ user_id: userId, channel_id: id }],
      ),
    );
    ipc.mockImplementation(async (command) =>
      command === begin
        ? 7
        : command === apply
          ? answer !== "superseded"
          : undefined,
    );
    const config = new Configuration({
      basePath: "https://example.test",
      fetchApi,
    });
    expect(
      await reconcileChannelMembership(
        config,
        rid,
        userId,
        teamId,
        id,
        "member",
        new AbortController().signal,
      ),
    ).toBe(answer === "member");
    expect(ipc.mock.calls[0]).toEqual([
      begin,
      { rid, teamId, channelId: id, change: "join" },
    ]);
    expect(ipc.mock.calls.map(([cmd]) => cmd)).toEqual(
      answer === "absent" ? [begin, release] : [begin, apply, release],
    );
    expect(ipc.mock.invocationCallOrder[0]).toBeLessThan(
      fetchApi.mock.invocationCallOrder[0],
    );
    expect(fetchApi).toHaveBeenCalledOnce();
    expect(fetchApi.mock.calls[0][1]?.method).toBe("GET");
  },
);

test("only a signed catalog stored after a confirmed rejoin retires the matching departure", async () => {
  const { write, changes } = fixture();
  const controller = new AbortController();
  const settle = vi.fn(() => controller.abort());
  changes.watchLeave(teamId, id, controller.signal, settle);
  const old = changes.beginCatalog(teamId);
  const data = projectTeamSidebar({
    teamId,
    channels: [
      {
        channel: {
          id,
          name: "design",
          displayName: "Design",
          type: "O",
          deleteAt: 0,
        },
        membership: { channelId: id, userId },
      },
    ],
    categories: [],
  });
  const readStored = vi.fn(async () => ({ selectedChannel: null, data }));
  ipc
    .mockResolvedValueOnce(1)
    .mockRejectedValueOnce("history_storage_unavailable");
  const result = await write(target, "join");
  if (result.kind !== "localPending")
    throw Error("Expected pending device update");
  expect(changes.needsJoinCheck(teamId, id)).toBe(true);
  const beforeRetry = changes.beginCatalog(teamId);
  ipc.mockResolvedValueOnce(true).mockResolvedValueOnce(undefined);
  await result.retryLocal();
  await old(data.channels, readStored);
  await beforeRetry(data.channels, readStored);
  await changes.beginCatalog("another team")(data.channels, readStored);
  await changes.beginCatalog(teamId)([], readStored);
  expect(readStored).not.toHaveBeenCalled();
  await changes.beginCatalog(teamId)(data.channels, async () => null);
  expect(settle).not.toHaveBeenCalled();
  await changes.beginCatalog(teamId)(data.channels, readStored);
  expect(settle).toHaveBeenCalledOnce();
  await old(data.channels, readStored);
  expect(readStored).toHaveBeenCalledOnce();
});

test("a stale composer revision after reserving a departure sends no DELETE and releases the reservation", async () => {
  ipc.mockResolvedValueOnce(12).mockResolvedValueOnce(true);
  const { write, fetchApi } = fixture("leave");
  const gone = new Error("expired before dispatch");
  await expect(
    write(target, "leave", undefined, async () => {
      throw gone;
    }),
  ).rejects.toBe(gone);
  expect(fetchApi).not.toHaveBeenCalled();
  expect(ipc.mock.calls.map(([name]) => name)).toEqual([begin, release]);
});
