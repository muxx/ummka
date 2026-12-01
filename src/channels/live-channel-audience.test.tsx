import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { ResponseError } from "../../vendor/mattermost/index.js";
import { liveChannelAudience } from "./live-channel-audience.ts";
import { useAccountPostObserver } from "./use-account-post-observer.ts";
import { useLiveChannelAudience } from "./use-live-channel-audience.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";

afterEach(cleanup);

const channel = "c".repeat(26);
const other = "d".repeat(26);
const team = "t".repeat(26);

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((accept) => {
    resolve = accept;
  });
  return { promise, resolve };
}

function signedAccount() {
  const lifetime = new AbortController();
  const ready =
    deferred<Parameters<WorkspaceConnection["observeChannelEvents"]>>();
  const account = {
    lifetime: lifetime.signal,
    observeChannelEvents: vi.fn<WorkspaceConnection["observeChannelEvents"]>(
      (...args) => {
        ready.resolve(args);
        return new Promise<void>((resolve) =>
          args[1].addEventListener("abort", () => resolve(), { once: true }),
        );
      },
    ),
    readChannelMemberCount: vi
      .fn<WorkspaceConnection["readChannelMemberCount"]>()
      .mockResolvedValue(2),
  };
  return {
    account: account as unknown as WorkspaceConnection,
    read: account.readChannelMemberCount,
    ready: ready.promise,
    lifetime,
  };
}

test("one signed audience is shared, held values cannot outlive membership or the socket, and unrelated channels do not reload", async () => {
  const { account, read, ready } = signedAccount();
  const pending = deferred<number>();
  const sessionIssue = vi.fn();
  const audience = liveChannelAudience(account);
  const { result, rerender } = renderHook(
    ({ open }) => {
      useAccountPostObserver(account, sessionIssue);
      return {
        main: useLiveChannelAudience(
          account,
          channel,
          true,
          team,
          sessionIssue,
        ),
        details: useLiveChannelAudience(
          account,
          open ? channel : other,
          true,
          team,
          sessionIssue,
        ),
      };
    },
    { initialProps: { open: true } },
  );
  const [apply, , socket, members] = await ready;
  expect(read.mock.calls.map(([id]) => id)).toEqual([channel]);
  expect(audience.confirmed(channel)).toBeUndefined();
  await act(async () => socket?.("original"));
  expect(audience.confirmed(channel)).toBe(2);
  expect(result.current.details.value).toBe(result.current.main.value);
  rerender({ open: false });
  await waitFor(() => expect(audience.confirmed(other)).toBe(2));
  const count = read.mock.calls.length;
  const fresh = deferred<number>();
  read.mockReturnValueOnce(pending.promise).mockReturnValueOnce(fresh.promise);
  await act(async () => members?.({ kind: "membership", channelId: channel }));
  expect(read.mock.calls.slice(count).map(([id]) => id)).toEqual([channel]);
  const obsolete = read.mock.lastCall?.[1];
  await act(async () => {
    members?.({ kind: "membership", channelId: channel });
    members?.({ kind: "membership", channelId: channel });
    expect(audience.confirmed(channel)).toBeUndefined();
    expect(audience.confirmed(other)).toBe(2);
  });
  expect(read.mock.calls.slice(count).map(([id]) => id)).toEqual([
    channel,
    channel,
  ]);
  expect(obsolete?.aborted).toBe(true);
  expect(read.mock.lastCall?.[1]?.aborted).toBe(false);
  expect(result.current.main.value).toEqual({ status: "ready", value: 2 });
  await act(async () => fresh.resolve(3));
  expect(result.current.main.value).toEqual({ status: "ready", value: 3 });
  expect(audience.confirmed(channel)).toBe(3);
  await act(async () => pending.resolve(99));
  expect(read).toHaveBeenCalledTimes(count + 2);
  expect(result.current.main.value).toEqual({ status: "ready", value: 3 });
  expect(audience.confirmed(channel)).toBe(3);
  await act(async () => {
    socket?.(null);
    expect(audience.confirmed(channel)).toBeUndefined();
    expect(audience.confirmed(other)).toBeUndefined();
    socket?.("resumed");
    socket?.("resumed");
    await apply({ kind: "reconcile" }, new AbortController().signal);
  });
  expect(read.mock.calls.slice(count + 2).map(([id]) => id)).toEqual([
    channel,
    other,
  ]);
  expect(audience.confirmed(channel)).toBe(2);
});

test("self-departure and a retired account suppress late counts while a real denial clears the header", async () => {
  const first = signedAccount(),
    second = signedAccount();
  const held = deferred<number>();
  first.read.mockReturnValueOnce(held.promise);
  const session = vi.fn(),
    denied = vi.fn();
  const { result, rerender } = renderHook(
    ({ account }) => {
      useAccountPostObserver(account, session);
      return useLiveChannelAudience(
        account,
        channel,
        true,
        team,
        session,
        denied,
      );
    },
    { initialProps: { account: first.account } },
  );
  const [, , socket, members] = await first.ready;
  const firstSignal = first.read.mock.calls[0][1];
  first.read.mockReturnValueOnce(held.promise);
  await act(async () => socket?.("session1"));
  await act(async () =>
    members?.({ kind: "membership", own: "left", channelId: channel }),
  );
  expect(firstSignal?.aborted).toBe(true);
  expect(first.read.mock.lastCall?.[1]?.aborted).toBe(true);
  expect(result.current.value.status).toBe("denied");
  expect(first.read).toHaveBeenCalledTimes(2);
  rerender({ account: second.account });
  const [, , otherSocket, otherMembers] = await second.ready;
  await act(async () => {
    first.lifetime.abort();
    held.resolve(99);
    otherSocket?.("session2");
  });
  const audience = liveChannelAudience(second.account);
  expect(audience.confirmed(channel)).toBe(2);
  expect(result.current.value).toEqual({ status: "ready", value: 2 });
  second.read.mockRejectedValueOnce(
    new ResponseError(new Response(null, { status: 403 })),
  );
  await act(async () =>
    otherMembers?.({ kind: "membership", channelId: channel }),
  );
  expect(audience.confirmed(channel)).toBeUndefined();
  expect(result.current.value).toEqual({ status: "denied" });
  expect(denied).toHaveBeenCalledTimes(2);
  expect(session).not.toHaveBeenCalled();
});

test("a replacement signed socket rechecks the count after a denied read", async () => {
  const { account, read, ready } = signedAccount();
  const sessionIssue = vi.fn();
  const audience = liveChannelAudience(account);
  const { result } = renderHook(() => {
    useAccountPostObserver(account, sessionIssue);
    return useLiveChannelAudience(account, channel, true, team, sessionIssue);
  });
  const [, , socket, members] = await ready;
  await act(async () => socket?.("first"));
  expect(audience.confirmed(channel)).toBe(2);
  const baseline = read.mock.calls.length;
  read.mockRejectedValueOnce(
    new ResponseError(new Response(null, { status: 403 })),
  );
  await act(async () => members?.({ kind: "membership", channelId: channel }));
  expect(result.current.value.status).toBe("denied");
  expect(audience.confirmed(channel)).toBeUndefined();
  const fresh = deferred<number>();
  read.mockReturnValueOnce(fresh.promise);
  await act(async () => {
    socket?.(null);
    expect(read).toHaveBeenCalledTimes(baseline + 1);
    socket?.("replacement");
    socket?.("replacement");
  });
  expect(read).toHaveBeenCalledTimes(baseline + 2);
  expect(audience.confirmed(channel)).toBeUndefined();
  await act(async () => fresh.resolve(3));
  expect(audience.confirmed(channel)).toBe(3);
  expect(result.current.value).toEqual({ status: "ready", value: 3 });
});

test("a saturated event reader drops counts until a fresh permit and checks only mounted audiences", async () => {
  const { account, read, ready } = signedAccount();
  const sessionIssue = vi.fn();
  const audience = liveChannelAudience(account);
  const { result } = renderHook(() => {
    useAccountPostObserver(account, sessionIssue);
    return useLiveChannelAudience(account, channel, true, team, sessionIssue);
  });
  const [, , socket, members] = await ready;
  await act(async () => socket?.("before-backlog"));
  expect(audience.confirmed(channel)).toBe(2);
  const before = read.mock.calls.length;
  const held = deferred<number>();
  read.mockReturnValueOnce(held.promise);
  await act(async () => members?.({ kind: "activeMembersChanged" }));
  const prior = read.mock.calls.at(-1)?.[1];
  await act(async () => {
    members?.({ kind: "readingPaused" });
    members?.({ kind: "membership", channelId: channel });
    members?.({ kind: "membership", channelId: other });
    members?.({ kind: "activeMembersChanged" });
    held.resolve(2);
  });
  expect(prior?.aborted).toBe(true);
  expect(read).toHaveBeenCalledTimes(before + 1);
  expect(audience.confirmed(channel)).toBeUndefined();
  expect(result.current.value).toEqual({ status: "ready", value: 2 });
  const fresh = deferred<number>();
  read.mockReturnValueOnce(fresh.promise);
  await act(async () => socket?.("after-backlog"));
  expect(read.mock.calls.slice(before).map(([id]) => id)).toEqual([
    channel,
    channel,
  ]);
  expect(audience.confirmed(channel)).toBeUndefined();
  await act(async () => fresh.resolve(3));
  expect(audience.confirmed(channel)).toBe(3);
});

test("resuming the writer on the same socket keeps a confirmed departure unavailable", async () => {
  const { account, read, ready } = signedAccount();
  const sessionIssue = vi.fn();
  const audience = liveChannelAudience(account);
  const { result } = renderHook(() => {
    useAccountPostObserver(account, sessionIssue);
    return useLiveChannelAudience(account, channel, true, team, sessionIssue);
  });
  const [, , socket, members] = await ready;
  await act(async () => socket?.("before-backlog"));
  const before = read.mock.calls.length;
  await act(async () => {
    members?.({ kind: "readingPaused" });
    members?.({ kind: "membership", channelId: channel, own: "left" });
    socket?.("after-backlog");
  });
  expect(result.current.value.status).toBe("denied");
  expect(audience.confirmed(channel)).toBeUndefined();
  expect(read).toHaveBeenCalledTimes(before);
});

test.each(["channel", "team"])(
  "a replayed %s departure survives the new writer until a join",
  async (scope) => {
    const { account, read, ready } = signedAccount();
    const issue = vi.fn();
    const audience = liveChannelAudience(account);
    const { result } = renderHook(() => {
      useAccountPostObserver(account, issue);
      return useLiveChannelAudience(account, channel, true, team, issue);
    });
    const [, , socket, members] = await ready;
    await act(async () => socket?.("before"));
    await act(async () => socket?.(null));
    const baseline = read.mock.calls.length;
    await act(async () => {
      if (scope === "team")
        members?.({ kind: "teamDeparture", teamId: team, own: true });
      else members?.({ kind: "membership", channelId: channel, own: "left" });
      socket?.("after");
    });
    expect(result.current.value.status).toBe("denied");
    expect(audience.confirmed(channel)).toBeUndefined();
    expect(read).toHaveBeenCalledTimes(baseline);
    await act(async () =>
      members?.({ kind: "membership", channelId: channel, own: "joined" }),
    );
    expect(audience.confirmed(channel)).toBe(2);
  },
);
test("a fresh queue checks an audience denied by an abandoned replay", async () => {
  const { account, ready, read } = signedAccount();
  const issue = vi.fn();
  const audience = liveChannelAudience(account);
  renderHook(() => {
    useAccountPostObserver(account, issue);
    return useLiveChannelAudience(account, channel, true, team, issue);
  });
  const [, , socket, members] = await ready;
  await act(async () => socket?.("before"));
  await act(async () => socket?.(null));
  const baseline = read.mock.calls.length;
  await act(async () => {
    members?.({ kind: "membership", channelId: channel, own: "left" });
    members?.({ kind: "policyChanged", freshQueue: true, policyGeneration: 2 });
    expect(audience.confirmed(channel)).toBeUndefined();
    socket?.("replacement");
  });
  expect(read).toHaveBeenCalledTimes(baseline + 1);
  expect(audience.confirmed(channel)).toBe(2);
});
test("a replacement socket confirms the count before a stalled old request settles", async () => {
  const { account, read, ready } = signedAccount();
  const sessionIssue = vi.fn();
  const audience = liveChannelAudience(account);
  const { result } = renderHook(() => {
    useAccountPostObserver(account, sessionIssue);
    return useLiveChannelAudience(account, channel, true, team, sessionIssue);
  });
  const [, , socket, members] = await ready;
  await act(async () => socket?.("first"));
  expect(audience.confirmed(channel)).toBe(2);
  const before = read.mock.calls.length;
  const held = deferred<number>();
  const replacement = deferred<number>();
  read
    .mockReturnValueOnce(held.promise)
    .mockReturnValueOnce(replacement.promise);
  await act(async () => members?.({ kind: "membership", channelId: channel }));
  expect(read).toHaveBeenCalledTimes(before + 1);
  const oldSignal = read.mock.lastCall?.[1];
  expect(oldSignal?.aborted).toBe(false);
  await act(async () => {
    socket?.(null);
    expect(audience.confirmed(channel)).toBeUndefined();
    socket?.("replacement");
  });
  try {
    expect(read).toHaveBeenCalledTimes(before + 2);
    expect(oldSignal?.aborted).toBe(true);
    expect(result.current.value).toEqual({ status: "ready", value: 2 });
    await act(async () => replacement.resolve(3));
    expect(audience.confirmed(channel)).toBe(3);
    await act(async () => held.resolve(99));
    expect(audience.confirmed(channel)).toBe(3);
    expect(result.current.value).toEqual({ status: "ready", value: 3 });
    expect(read).toHaveBeenCalledTimes(before + 2);
  } finally {
    await act(async () => {
      held.resolve(99);
      replacement.resolve(3);
    });
  }
});

test("a signed header read can finish after the socket closes while typing stays unavailable", async () => {
  const { account, read, ready } = signedAccount();
  const sessionIssue = vi.fn();
  const audience = liveChannelAudience(account);
  const { result, rerender } = renderHook(
    ({ entered }) => {
      useAccountPostObserver(account, sessionIssue);
      return useLiveChannelAudience(
        account,
        entered ? other : null,
        true,
        team,
        sessionIssue,
      );
    },
    { initialProps: { entered: false } },
  );
  const [, , socket] = await ready;
  await act(async () => socket?.("first"));
  const header = deferred<number>();
  const reconnect = deferred<number>();
  read
    .mockReturnValueOnce(header.promise)
    .mockReturnValueOnce(reconnect.promise);
  rerender({ entered: true });
  expect(read.mock.calls.map(([id]) => id)).toEqual([other]);
  const firstSignal = read.mock.lastCall?.[1];
  try {
    await act(async () => socket?.(null));
    expect(firstSignal?.aborted).toBe(false);
    expect(audience.confirmed(other)).toBeUndefined();
    expect(result.current.value).toEqual({ status: "loading" });
    await act(async () => header.resolve(2));
    expect(result.current.value).toEqual({ status: "ready", value: 2 });
    expect(audience.confirmed(other)).toBeUndefined();
    expect(read).toHaveBeenCalledTimes(1);
    await act(async () => socket?.("replacement"));
    expect(result.current.value).toEqual({ status: "ready", value: 2 });
    expect(audience.confirmed(other)).toBeUndefined();
    expect(read.mock.calls.map(([id]) => id)).toEqual([other, other]);
    await act(async () => reconnect.resolve(3));
    expect(result.current.value).toEqual({ status: "ready", value: 3 });
    expect(audience.confirmed(other)).toBe(3);
  } finally {
    await act(async () => {
      header.resolve(2);
      reconnect.resolve(3);
    });
  }
});

test("a conversation opened between sockets gets a fresh count without waiting for the disconnected read", async () => {
  const { account, read, ready } = signedAccount();
  const sessionIssue = vi.fn();
  const audience = liveChannelAudience(account);
  const { result, rerender } = renderHook(
    ({ entered }) => {
      useAccountPostObserver(account, sessionIssue);
      return useLiveChannelAudience(
        account,
        entered ? other : null,
        true,
        team,
        sessionIssue,
      );
    },
    { initialProps: { entered: false } },
  );
  const [, , socket] = await ready;
  await act(async () => {
    socket?.("first");
    socket?.(null);
  });
  const disconnected = deferred<number>();
  const replacement = deferred<number>();
  read
    .mockReturnValueOnce(disconnected.promise)
    .mockReturnValueOnce(replacement.promise);
  rerender({ entered: true });
  expect(read.mock.calls.map(([id]) => id)).toEqual([other]);
  const disconnectedSignal = read.mock.lastCall?.[1];
  expect(disconnectedSignal?.aborted).toBe(false);
  try {
    await act(async () => {
      socket?.("replacement");
      socket?.("replacement");
    });
    expect(read.mock.calls.map(([id]) => id)).toEqual([other, other]);
    expect(disconnectedSignal?.aborted).toBe(true);
    expect(audience.confirmed(other)).toBeUndefined();
    expect(result.current.value).toEqual({ status: "loading" });
    await act(async () => replacement.resolve(3));
    expect(audience.confirmed(other)).toBe(3);
    await act(async () => disconnected.resolve(99));
    expect(result.current.value).toEqual({ status: "ready", value: 3 });
    expect(audience.confirmed(other)).toBe(3);
    expect(read).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => {
      disconnected.resolve(99);
      replacement.resolve(3);
    });
  }
});

test("an addressed own team departure clears open counts while their old stats are held", async () => {
  const { account, read, ready } = signedAccount();
  const privateChannel = "p".repeat(26);
  const group = "g".repeat(26);
  const untouchedTeam = "y".repeat(26);
  const audience = liveChannelAudience(account);
  const sessionIssue = vi.fn();
  const lostAccess = vi.fn();
  read.mockResolvedValue(3);
  const { result } = renderHook(() => {
    useAccountPostObserver(account, sessionIssue);
    return {
      main: useLiveChannelAudience(
        account,
        channel,
        true,
        team,
        sessionIssue,
        lostAccess,
      ),
      private: useLiveChannelAudience(
        account,
        privateChannel,
        true,
        team,
        sessionIssue,
        lostAccess,
      ),
      other: useLiveChannelAudience(
        account,
        other,
        true,
        untouchedTeam,
        sessionIssue,
      ),
      group: useLiveChannelAudience(account, group, true, null, sessionIssue),
    };
  });
  const [, , socket, members] = await ready;
  await act(async () => socket?.("same-socket"));
  expect(result.current.main.value).toEqual({ status: "ready", value: 3 });
  expect(result.current.private.value).toEqual({ status: "ready", value: 3 });
  const held = deferred<number>();
  read.mockReturnValueOnce(held.promise);
  await act(async () => members?.({ kind: "membership", channelId: channel }));
  const captured = read.mock.lastCall?.[1];
  expect(captured?.aborted).toBe(false);
  const reads = read.mock.calls.length;
  const ownDeparture = {
    kind: "teamDeparture" as const,
    teamId: team,
    own: true,
  };
  await act(async () => members?.(ownDeparture));
  expect(result.current.main.value.status).toBe("denied");
  expect(result.current.private.value.status).toBe("denied");
  expect(captured?.aborted).toBe(true);
  expect(audience.confirmed(channel)).toBeUndefined();
  expect(audience.confirmed(privateChannel)).toBeUndefined();
  expect(audience.confirmed(other)).toBe(3);
  expect(audience.confirmed(group)).toBe(3);
  expect(lostAccess).toHaveBeenCalledTimes(2);
  await act(async () => held.resolve(99));
  expect(result.current.main.value.status).toBe("denied");
  expect(read).toHaveBeenCalledTimes(reads);
});

test("one signed team departure updates only its open public and private audiences on the same socket", async () => {
  const { account, read, ready } = signedAccount();
  const privateChannel = "p".repeat(26);
  const direct = "x".repeat(26);
  const group = "g".repeat(26);
  const secondTeam = "y".repeat(26);
  const audience = liveChannelAudience(account);
  const sessionIssue = vi.fn();
  read.mockResolvedValue(3);
  const view = renderHook(() => {
    useAccountPostObserver(account, sessionIssue);
    return {
      main: useLiveChannelAudience(account, channel, true, team, sessionIssue),
      reply: useLiveChannelAudience(
        account,
        privateChannel,
        true,
        team,
        sessionIssue,
      ),
      other: useLiveChannelAudience(
        account,
        other,
        true,
        secondTeam,
        sessionIssue,
      ),
      direct: useLiveChannelAudience(account, direct, true, null, sessionIssue),
      group: useLiveChannelAudience(account, group, true, null, sessionIssue),
    };
  });
  const [, , socket, members] = await ready;
  await act(async () => socket?.("same-socket"));
  for (const id of [channel, privateChannel, other, direct, group])
    expect(audience.confirmed(id)).toBe(3);
  const count = read.mock.calls.length;
  const held = deferred<number>();
  read.mockReturnValueOnce(held.promise).mockResolvedValueOnce(2);
  try {
    await act(async () => {
      members?.({ kind: "teamDeparture", teamId: team, own: false });
      expect(audience.confirmed(channel)).toBeUndefined();
      expect(audience.confirmed(privateChannel)).toBeUndefined();
    });
    expect(read.mock.calls.slice(count).map(([id]) => id)).toEqual([
      channel,
      privateChannel,
    ]);
    expect(view.result.current.main.value).toEqual({
      status: "ready",
      value: 3,
    });
    expect(view.result.current.reply.value).toEqual({
      status: "ready",
      value: 2,
    });
    for (const id of [other, direct, group])
      expect(audience.confirmed(id)).toBe(3);
    await act(async () => held.resolve(2));
    expect(audience.confirmed(channel)).toBe(2);
    expect(audience.confirmed(privateChannel)).toBe(2);
    expect(read).toHaveBeenCalledTimes(count + 2);
  } finally {
    await act(async () => held.resolve(2));
  }
});

test.each(["interrupted", "deferred"] as const)(
  "an %s initial header read resumes when a paused socket closes",
  async (timing) => {
    const { account, read, ready } = signedAccount();
    const sessionIssue = vi.fn();
    const audience = liveChannelAudience(account);
    const interrupted = deferred<number>();
    const resumed = deferred<number>();
    const { result, rerender } = renderHook(
      ({ entered }) => {
        useAccountPostObserver(account, sessionIssue);
        return useLiveChannelAudience(
          account,
          entered ? channel : null,
          true,
          team,
          sessionIssue,
        );
      },
      { initialProps: { entered: false } },
    );
    const [, , socket, members] = await ready;
    await act(async () => socket?.("first"));
    if (timing === "interrupted") {
      read.mockReturnValueOnce(interrupted.promise);
      rerender({ entered: true });
    }
    const oldSignal = read.mock.calls[0]?.[1];
    read.mockReturnValueOnce(resumed.promise);
    try {
      await act(async () => members?.({ kind: "readingPaused" }));
      if (timing === "interrupted") expect(oldSignal?.aborted).toBe(true);
      else rerender({ entered: true });
      expect(result.current.value).toEqual({ status: "loading" });
      const before = timing === "interrupted" ? 1 : 0;
      expect(read).toHaveBeenCalledTimes(before);
      await act(async () => socket?.(null));
      expect(read).toHaveBeenCalledTimes(before + 1);
      expect(audience.confirmed(channel)).toBeUndefined();
      await act(async () => resumed.resolve(4));
      expect(result.current.value).toEqual({ status: "ready", value: 4 });
      expect(audience.confirmed(channel)).toBeUndefined();
      await act(async () => {
        socket?.(null);
        interrupted.resolve(99);
      });
      expect(result.current.value).toEqual({ status: "ready", value: 4 });
      expect(read).toHaveBeenCalledTimes(before + 1);
    } finally {
      await act(async () => {
        interrupted.resolve(99);
        resumed.resolve(4);
      });
    }
  },
);

test("socket loss after a pause refreshes only the interrupted header", async () => {
  const { account, read, ready } = signedAccount();
  const sessionIssue = vi.fn();
  const audience = liveChannelAudience(account);
  const held = deferred<number>();
  const fresh = deferred<number>();
  const { result } = renderHook(() => {
    useAccountPostObserver(account, sessionIssue);
    return {
      header: useLiveChannelAudience(
        account,
        channel,
        true,
        team,
        sessionIssue,
      ),
      other: useLiveChannelAudience(account, other, true, team, sessionIssue),
    };
  });
  const [, , socket, members] = await ready;
  await act(async () => socket?.("first"));
  expect(audience.confirmed(channel)).toBe(2);
  expect(audience.confirmed(other)).toBe(2);
  const before = read.mock.calls.length;
  read.mockReturnValueOnce(held.promise).mockReturnValueOnce(fresh.promise);
  await act(async () => members?.({ kind: "membership", channelId: channel }));
  const signal = read.mock.lastCall?.[1];
  try {
    await act(async () => {
      members?.({ kind: "readingPaused" });
      socket?.(null);
    });
    expect(signal?.aborted).toBe(true);
    expect(result.current.header.value).toEqual({ status: "ready", value: 2 });
    expect(read.mock.calls.slice(before).map(([id]) => id)).toEqual([
      channel,
      channel,
    ]);
    await act(async () => fresh.resolve(3));
    expect(result.current.header.value).toEqual({ status: "ready", value: 3 });
    expect(result.current.other.value).toEqual({ status: "ready", value: 2 });
    expect(audience.confirmed(channel)).toBeUndefined();
    expect(audience.confirmed(other)).toBeUndefined();
    await act(async () => held.resolve(99));
    expect(result.current.header.value).toEqual({ status: "ready", value: 3 });
    expect(read).toHaveBeenCalledTimes(before + 2);
  } finally {
    await act(async () => {
      held.resolve(99);
      fresh.resolve(3);
    });
  }
});
