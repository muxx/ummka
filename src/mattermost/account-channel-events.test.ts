// @vitest-environment jsdom
import { invoke } from "@tauri-apps/api/core";
import { afterEach, expect, test, vi } from "vitest";
import {
  accountChannelEvents,
  type ChannelEventNotice,
} from "./account-channel-events.ts";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  Channel: class<T> {
    constructor(readonly onmessage: (packet: T) => void) {}
  },
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { resolve, promise };
}
afterEach(() => {
  vi.resetAllMocks();
  vi.restoreAllMocks();
});

test("offline cancels application and an earlier generation cannot acknowledge the next notice", async () => {
  const started = deferred<void>(),
    applied = deferred<void>(),
    released = deferred<void>();
  const received = deferred<(packet: unknown) => void>(),
    stopped = deferred<void>();
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "prepare_channel_observer") return "observer";
    if (command === "run_channel_observer") {
      received.resolve(
        (args as { events: { onmessage: (packet: unknown) => void } }).events
          .onmessage,
      );
      return stopped.promise;
    }
    if (command === "close_channel_observer") stopped.resolve();
    if (command === "acknowledge_channel_notice") applied.resolve();
    if (command === "send_channel_typing") return true;
  });
  const owner = new AbortController();
  const attempts: AbortSignal[] = [];
  const audienceChanged = vi.fn();
  const apply = async (_notice: ChannelEventNotice, signal: AbortSignal) => {
    attempts.push(signal);
    if (attempts.length === 1) {
      started.resolve();
      await released.promise;
    }
  };
  const { observeChannelEvents: observe, sendTyping } = accountChannelEvents(7);
  const socketChanged = vi.fn();
  const done = observe(apply, owner.signal, socketChanged, audienceChanged);
  const send = await received.promise;
  const packet = {
    kind: "notice",
    receipt: "old",
    generation: 0,
    notice: { kind: "reconcile" },
  };
  const channel = "a".repeat(26),
    root = "b".repeat(26);
  expect(await sendTyping(channel)).toBe(false);
  send({ kind: "socket", generation: 0, socket: "first-physical-socket" });
  expect(await sendTyping(channel)).toBe(true);
  send(packet);
  await started.promise;
  const audience = {
    kind: "audience",
    generation: 0,
    socket: "first-physical-socket",
    revision: 1,
    change: { kind: "membership", channelId: channel },
  };
  send(audience);
  expect(audienceChanged.mock.calls).toEqual([
    [{ kind: "membership", channelId: channel }],
  ]);
  expect(invoke).not.toHaveBeenCalledWith(
    "acknowledge_channel_notice",
    expect.anything(),
  );
  online.mockReturnValue(false);
  window.dispatchEvent(new Event("offline"));
  expect(await sendTyping(channel, root)).toBe(false);
  expect(attempts[0].aborted).toBe(true);
  online.mockReturnValue(true);
  window.dispatchEvent(new Event("online"));
  send({ kind: "socket", generation: 0, socket: "late-old-socket" });
  expect(await sendTyping(channel, root)).toBe(false);
  send({ kind: "socket", generation: 2, socket: "second-physical-socket" });
  expect(await sendTyping(channel, root)).toBe(true);
  send(packet);
  send(audience);
  send({ ...audience, generation: 2 });
  expect(audienceChanged).toHaveBeenCalledTimes(1);
  send({
    ...audience,
    generation: 2,
    socket: "second-physical-socket",
    change: { kind: "membership", channelId: channel, own: "left" },
  });
  expect(audienceChanged).toHaveBeenLastCalledWith({
    kind: "membership",
    channelId: channel,
    own: "left",
  });
  send({ ...audience, generation: 2, socket: "second-physical-socket" });
  expect(audienceChanged).toHaveBeenCalledTimes(2);
  const direct = "d".repeat(26);
  expect(await sendTyping(direct, root, null)).toBe(true);
  send({ ...packet, receipt: "new", generation: 2 });
  send({ kind: "cancel", receipt: "old" });
  released.resolve();
  await applied.promise;
  expect(attempts).toHaveLength(2);
  expect(attempts[1].aborted).toBe(false);
  expect(
    vi
      .mocked(invoke)
      .mock.calls.filter(([cmd]) => cmd === "acknowledge_channel_notice"),
  ).toEqual([
    [
      "acknowledge_channel_notice",
      { rid: 7, observer: "observer", receipt: "new" },
    ],
  ]);
  owner.abort();
  await done;
  expect(socketChanged.mock.calls).toEqual([
    ["first-physical-socket"],
    [null],
    ["second-physical-socket"],
    [null],
  ]);
  expect(await sendTyping(channel, root)).toBe(false);
  expect(
    vi
      .mocked(invoke)
      .mock.calls.filter(([cmd]) => cmd === "send_channel_typing"),
  ).toEqual([
    [
      "send_channel_typing",
      {
        rid: 7,
        socket: "first-physical-socket",
        revision: 0,
        channelId: channel,
        teamId: null,
        rootId: null,
      },
    ],
    [
      "send_channel_typing",
      {
        rid: 7,
        socket: "second-physical-socket",
        revision: 0,
        channelId: channel,
        teamId: null,
        rootId: root,
      },
    ],
    [
      "send_channel_typing",
      {
        rid: 7,
        socket: "second-physical-socket",
        revision: 1,
        channelId: direct,
        teamId: null,
        rootId: root,
      },
    ],
  ]);
  expect(invoke).toHaveBeenCalledWith("close_channel_observer", {
    rid: 7,
    observer: "observer",
  });
});

test("remount waits for a cancelled native preparation to release its subscription", async () => {
  const prepared = deferred<string>(),
    closed = deferred<void>();
  const visits: string[] = [];
  let opens = 0;
  vi.mocked(invoke).mockImplementation(async (command) => {
    visits.push(command);
    if (command === "prepare_channel_observer")
      return ++opens === 1 ? prepared.promise : "second";
    if (command === "close_channel_observer" && opens === 1)
      return closed.promise;
    if (command === "run_channel_observer")
      throw new Error("signed account retired");
  });
  const first = new AbortController(),
    second = new AbortController();
  const { observeChannelEvents: observe } = accountChannelEvents(8);
  const a = observe(async () => undefined, first.signal);
  first.abort();
  const b = observe(async () => undefined, second.signal);
  prepared.resolve("first");
  await vi.waitFor(() =>
    expect(visits).toEqual([
      "prepare_channel_observer",
      "close_channel_observer",
    ]),
  );
  closed.resolve();
  await a;
  await expect(b).rejects.toThrow("signed account retired");
  expect(visits).toEqual([
    "prepare_channel_observer",
    "close_channel_observer",
    "prepare_channel_observer",
    "run_channel_observer",
    "close_channel_observer",
  ]);
});

test("ordered subscribers receive the same receipts with or without early audience observation", async () => {
  const receivers = new Map<number, (packet: unknown) => void>();
  const streams = new Map<number, ReturnType<typeof deferred<void>>>();
  const acknowledged = new Map<number, ReturnType<typeof deferred<void>>>();
  for (const rid of [7, 8]) {
    streams.set(rid, deferred());
    acknowledged.set(rid, deferred());
  }
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    const { rid, events } = args as {
      rid: number;
      events?: { onmessage: (packet: unknown) => void };
    };
    if (command === "prepare_channel_observer") return `${rid}`;
    if (command === "run_channel_observer" && events) {
      receivers.set(rid, events.onmessage);
      return streams.get(rid)?.promise;
    }
    if (command === "acknowledge_channel_notice")
      acknowledged.get(rid)?.resolve();
    if (command === "close_channel_observer") streams.get(rid)?.resolve();
  });
  const owner = new AbortController();
  const onAudience = vi.fn();
  const held = deferred<void>();
  const ordinary: ChannelEventNotice[] = [];
  const withAudience: ChannelEventNotice[] = [];
  const normal = accountChannelEvents(7).observeChannelEvents(
    async (notice) => {
      ordinary.push(notice);
      await held.promise;
    },
    owner.signal,
  );
  const optedIn = accountChannelEvents(8).observeChannelEvents(
    async (notice) => {
      withAudience.push(notice);
      await held.promise;
    },
    owner.signal,
    undefined,
    onAudience,
  );
  try {
    await vi.waitFor(() => expect(receivers.size).toBe(2));
    const channelId = "a".repeat(26);
    const posts = { kind: "posts", changes: [] };
    for (const [rid, receive] of receivers) {
      receive({ kind: "socket", generation: 0, socket: `${rid}` });
      receive({
        kind: "notice",
        generation: 0,
        receipt: "post",
        notice: posts,
      });
    }
    await vi.waitFor(() => {
      expect(ordinary).toEqual([posts]);
      expect(withAudience).toEqual([posts]);
    });
    const changes = [
      { kind: "readingPaused" },
      { kind: "membership", channelId, own: "left" },
      { kind: "activeMembersChanged" },
    ];
    for (const [rid, receive] of receivers)
      for (const [index, change] of changes.entries())
        receive({
          kind: "audience",
          generation: 0,
          socket: `${rid}`,
          revision: index + 1,
          change,
        });
    expect(onAudience.mock.calls).toEqual(changes.map((change) => [change]));
    expect(invoke).not.toHaveBeenCalledWith(
      "acknowledge_channel_notice",
      expect.anything(),
    );
    held.resolve();
    await Promise.all([...acknowledged.values()].map(({ promise }) => promise));
    expect(ordinary).toEqual([posts]);
    expect(withAudience).toEqual([posts]);
    expect(onAudience).toHaveBeenCalledTimes(3);
  } finally {
    held.resolve();
    owner.abort();
    await Promise.all([normal, optedIn]);
  }
});
