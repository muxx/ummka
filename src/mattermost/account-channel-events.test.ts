// @vitest-environment jsdom
import { invoke } from "@tauri-apps/api/core";
import { afterEach, expect, test, vi } from "vitest";
import {
  accountChannelEvents,
  type ChannelEventNotice,
} from "./account-channel-events.ts";
import { openAccountRestConnection } from "./native-rest.ts";

const platform = vi.hoisted(() => ({ mobile: false }));
vi.mock("../build-platform.ts", async (original) => ({
  ...(await original<typeof import("../build-platform.ts")>()),
  get isMobile() {
    return platform.mobile;
  },
}));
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
  platform.mobile = false;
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
  });
  const owner = new AbortController();
  const attempts: AbortSignal[] = [];
  const apply = async (_notice: ChannelEventNotice, signal: AbortSignal) => {
    attempts.push(signal);
    if (attempts.length === 1) {
      started.resolve();
      await released.promise;
    }
  };
  const observe = accountChannelEvents(7);
  const done = observe(apply, owner.signal);
  const send = await received.promise;
  const packet = {
    kind: "notice",
    receipt: "old",
    generation: 0,
    notice: { kind: "reconcile" },
  };
  send(packet);
  await started.promise;
  online.mockReturnValue(false);
  window.dispatchEvent(new Event("offline"));
  expect(attempts[0].aborted).toBe(true);
  online.mockReturnValue(true);
  window.dispatchEvent(new Event("online"));
  send(packet);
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
  const observe = accountChannelEvents(8);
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

const ipc = vi.mocked(invoke);

type Notice = Extract<ChannelEventNotice, { kind: "ownPostReminderReceipt" }>;
const first: Notice = {
  kind: "ownPostReminderReceipt",
  receiptId: "a".repeat(26),
  channelId: "c".repeat(26),
  postId: "p".repeat(26),
  teamName: "",
  targetTime: 1_817_000_123,
};

function fixture() {
  const subscriptions = new Map<
    string,
    { event: (packet: unknown) => void; close: () => void }
  >();
  const acknowledgements: string[] = [];
  let sequence = 0;
  ipc.mockImplementation(async (command, args) => {
    if (command === "prepare_channel_observer") return String(++sequence);
    const options = args as {
      observer: string;
      receipt: string;
      events: { onmessage: (packet: unknown) => void };
    };
    if (command === "run_channel_observer")
      return new Promise<void>((resolve) =>
        subscriptions.set(options.observer, {
          event: options.events.onmessage,
          close: resolve,
        }),
      );
    if (command === "close_channel_observer") {
      subscriptions.get(options.observer)?.close();
      return;
    }
    if (command === "acknowledge_channel_notice") {
      acknowledgements.push(options.receipt);
      return true;
    }
    if (command === "set_channel_observer_active") return;
    throw Error(`Unexpected IPC command ${command}`);
  });
  return {
    acknowledgements,
    async send(
      observer: string,
      receipt: string,
      notice: ChannelEventNotice,
      generation = 0,
    ) {
      await vi.waitFor(() => expect(subscriptions.has(observer)).toBe(true));
      subscriptions.get(observer)?.event({
        kind: "notice",
        notice,
        receipt,
        generation,
      });
    },
  };
}

test("a desktop observer starts hidden and only network changes interrupt it", async () => {
  const native = fixture();
  const controller = new AbortController();
  const visibility = vi.spyOn(document, "visibilityState", "get");
  visibility.mockReturnValue("hidden");
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  const reached = deferred<AbortSignal>();
  const retired = deferred<void>();
  const apply = vi.fn(
    async (_notice: ChannelEventNotice, signal: AbortSignal) => {
      if (apply.mock.calls.length !== 2) return;
      reached.resolve(signal);
      await new Promise<void>((done) =>
        signal.addEventListener("abort", () => done(), { once: true }),
      );
      retired.resolve();
    },
  );
  const observed = accountChannelEvents(1)(apply, controller.signal);
  const channel: ChannelEventNotice = {
    kind: "posts",
    changes: [
      {
        kind: "created",
        channelId: "c".repeat(26),
        postId: "p".repeat(26),
        rootId: null,
        audience: { mentioned: true, following: false },
        notification: { channelKind: "O", channelDisplayName: "News" },
      },
    ],
  };
  const thread: ChannelEventNotice = {
    kind: "posts",
    changes: [
      {
        kind: "created",
        channelId: "c".repeat(26),
        postId: "r".repeat(26),
        rootId: "p".repeat(26),
        audience: { mentioned: false, following: true },
        notification: { channelKind: "O", senderName: "@colleague" },
      },
    ],
  };
  try {
    await native.send("1", "hidden-channel", channel);
    expect(ipc).toHaveBeenCalledWith("prepare_channel_observer", {
      rid: 1,
      active: true,
    });
    await vi.waitFor(() =>
      expect(native.acknowledgements).toEqual(["hidden-channel"]),
    );
    await native.send("1", "held-thread", thread);
    const attempt = await reached.promise;
    online.mockReturnValue(false);
    window.dispatchEvent(new Event("offline"));
    expect(attempt.aborted).toBe(true);
    await retired.promise;
    await native.send("1", "still-offline", thread, 1);
    online.mockReturnValue(true);
    window.dispatchEvent(new Event("online"));
    await native.send("1", "hidden-thread", thread, 2);
    await vi.waitFor(() =>
      expect(native.acknowledgements).toEqual([
        "hidden-channel",
        "hidden-thread",
      ]),
    );
    visibility.mockReturnValue("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    await native.send("1", "restored", { kind: "reconcile" }, 2);
    await vi.waitFor(() =>
      expect(native.acknowledgements).toEqual([
        "hidden-channel",
        "hidden-thread",
        "restored",
      ]),
    );
    expect(apply.mock.calls.map(([notice]) => notice)).toEqual([
      channel,
      thread,
      thread,
      { kind: "reconcile" },
    ]);
    expect(
      ipc.mock.calls.filter(([cmd]) => cmd === "set_channel_observer_active"),
    ).toEqual([
      [
        "set_channel_observer_active",
        { rid: 1, observer: "1", active: false, generation: 1 },
      ],
      [
        "set_channel_observer_active",
        { rid: 1, observer: "1", active: true, generation: 2 },
      ],
    ]);
  } finally {
    controller.abort();
    await observed;
  }
});

test("an initially hidden mobile observer starts only when its window is visible", async () => {
  platform.mobile = true;
  const native = fixture();
  const controller = new AbortController();
  const visibility = vi.spyOn(document, "visibilityState", "get");
  visibility.mockReturnValue("hidden");
  const apply = vi.fn().mockResolvedValue(undefined);
  const observed = accountChannelEvents(1)(apply, controller.signal);
  try {
    await native.send("1", "hidden", { kind: "reconcile" });
    expect(ipc).toHaveBeenCalledWith("prepare_channel_observer", {
      rid: 1,
      active: false,
    });
    expect(apply).not.toHaveBeenCalled();
    visibility.mockReturnValue("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    await native.send("1", "foreground", { kind: "reconcile" }, 1);
    await vi.waitFor(() =>
      expect(native.acknowledgements).toEqual(["foreground"]),
    );
    expect(apply).toHaveBeenCalledOnce();
  } finally {
    controller.abort();
    await observed;
  }
});

test("abandoned applications can replay while a completed reminder is deduplicated per account", async () => {
  const native = fixture();
  const observe = accountChannelEvents(1);
  const cancelled = new AbortController();
  let abandonedSignal: AbortSignal | undefined;
  const applying = observe(async (_, signal) => {
    abandonedSignal = signal;
    await new Promise<void>((resolve) =>
      signal.addEventListener("abort", () => resolve(), { once: true }),
    );
  }, cancelled.signal);
  await native.send("1", "abandoned", first);
  await vi.waitFor(() => expect(abandonedSignal).toBeDefined());
  cancelled.abort();
  await applying;
  expect(abandonedSignal?.aborted).toBe(true);
  expect(native.acknowledgements).toEqual([]);

  const replacement = new AbortController();
  const apply = vi.fn().mockResolvedValue(undefined);
  const observed = observe(apply, replacement.signal);
  const second = { ...first, receiptId: "b".repeat(26) };
  try {
    await native.send("2", "replayed", first);
    await vi.waitFor(() =>
      expect(native.acknowledgements).toEqual(["replayed"]),
    );
    await native.send("2", "duplicate", first);
    await native.send("2", "second", second);
    await vi.waitFor(() =>
      expect(native.acknowledgements).toEqual([
        "replayed",
        "duplicate",
        "second",
      ]),
    );
    expect(apply.mock.calls.map(([notice]) => notice)).toEqual([first, second]);
  } finally {
    replacement.abort();
    await observed;
  }

  const peer = new AbortController();
  const peerApply = vi.fn().mockResolvedValue(undefined);
  const peerObserved = accountChannelEvents(2)(peerApply, peer.signal);
  try {
    await native.send("3", "peer", first);
    await vi.waitFor(() => expect(peerApply).toHaveBeenCalledOnce());
  } finally {
    peer.abort();
    await peerObserved;
  }
});

test("a reminder packet from a previous foreground generation is discarded", async () => {
  platform.mobile = true;
  const native = fixture();
  const controller = new AbortController();
  const apply = vi.fn().mockResolvedValue(undefined);
  let visibility = document.visibilityState;
  const before = Object.getOwnPropertyDescriptor(document, "visibilityState");
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => visibility,
  });
  const observed = accountChannelEvents(1)(apply, controller.signal);
  try {
    await vi.waitFor(() =>
      expect(ipc).toHaveBeenCalledWith(
        "run_channel_observer",
        expect.anything(),
      ),
    );
    visibility = "hidden";
    document.dispatchEvent(new Event("visibilitychange"));
    visibility = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() =>
      expect(ipc).toHaveBeenCalledWith("set_channel_observer_active", {
        rid: 1,
        observer: "1",
        generation: 2,
        active: true,
      }),
    );
    await native.send("1", "previous", first);
    await native.send("1", "current", first, 2);
    await vi.waitFor(() =>
      expect(native.acknowledgements).toEqual(["current"]),
    );
    expect(apply).toHaveBeenCalledOnce();
  } finally {
    controller.abort();
    await observed;
    if (before) Object.defineProperty(document, "visibilityState", before);
    else Reflect.deleteProperty(document, "visibilityState");
  }
});

const created = {
  kind: "posts",
  changes: [
    {
      kind: "created",
      channelId: "c".repeat(26),
      postId: "p".repeat(26),
      rootId: null,
      audience: { mentioned: false, following: false },
      notification: {
        channelKind: "O",
        senderName: "@author",
        image: false,
        otherFile: false,
      },
    },
  ],
} satisfies ChannelEventNotice;

test.each([
  {
    scene: "reminder receipt",
    notice: first,
    peerNotice: { ...first, receiptId: "b".repeat(26) },
  },
  {
    scene: "post notification",
    notice: created,
    peerNotice: {
      ...created,
      changes: created.changes.map((change) => ({
        ...change,
        postId: "b".repeat(26),
        notification: {
          channelKind: "P" as const,
          senderName: "@reader",
          image: true,
          otherFile: true,
        },
      })),
    },
  },
])(
  "starting account close cancels a held $scene before native close settles",
  ({ notice, peerNotice }) => checkRetiredNotice(notice, peerNotice),
);

async function checkRetiredNotice(
  notice: ChannelEventNotice,
  peerNotice: ChannelEventNotice,
) {
  const nativeClose = deferred<void>();
  const readStarted = deferred<AbortSignal>();
  const releaseRead = deferred<void>();
  const readFinished = deferred<void>();
  const subscriptions = new Map<
    number,
    {
      send: (packet: unknown) => void;
      stop: () => void;
    }
  >();
  const acknowledgements: [number, string][] = [];
  const ownId = "u".repeat(26);
  const peerId = "v".repeat(26);
  ipc.mockImplementation(async (command, args) => {
    const request = args as {
      rid: number;
      userId: string;
      receipt: string;
      events: { onmessage: (packet: unknown) => void };
    };
    switch (command) {
      case "open_rest_connection":
        return request.userId === ownId ? 1 : 2;
      case "prepare_channel_observer":
        return `observer-${request.rid}`;
      case "run_channel_observer":
        return new Promise<void>((stop) =>
          subscriptions.set(request.rid, {
            send: request.events.onmessage,
            stop,
          }),
        );
      case "close_channel_observer":
        subscriptions.get(request.rid)?.stop();
        return;
      case "close_rest_connection":
        if (request.rid === 1) await nativeClose.promise;
        subscriptions.get(request.rid)?.stop();
        return;
      case "acknowledge_channel_notice":
        acknowledgements.push([request.rid, request.receipt]);
        return true;
      default:
        throw Error(`Unexpected IPC command ${command}`);
    }
  });

  const base = "https://chat.example.test/team";
  const owner = await openAccountRestConnection(base, ownId);
  const peer = await openAccountRestConnection(base, peerId);
  const caller = new AbortController();
  const peerCaller = new AbortController();
  const publish = vi.fn();
  const deliver = owner
    .observeChannelEvents(async (_, signal) => {
      readStarted.resolve(signal);
      await releaseRead.promise;
      if (!signal.aborted) publish();
      readFinished.resolve();
    }, caller.signal)
    .catch((error: unknown) => error);
  const peerApply = vi.fn().mockResolvedValue(undefined);
  const peerDelivery = peer.observeChannelEvents(peerApply, peerCaller.signal);
  const packet = { kind: "notice", generation: 0, notice };
  let closing: Promise<void> | undefined;
  try {
    await vi.waitFor(() => expect(subscriptions.size).toBe(2));
    subscriptions.get(1)?.send({ ...packet, receipt: "retiring" });
    const signal = await readStarted.promise;

    closing = owner.close();
    expect(owner.lifetime.aborted).toBe(true);
    expect(caller.signal.aborted).toBe(false);
    expect(ipc).toHaveBeenCalledWith("close_rest_connection", { rid: 1 });
    subscriptions.get(1)?.send({ ...packet, receipt: "late-old-owner" });
    releaseRead.resolve();
    await readFinished.promise;
    subscriptions
      .get(2)
      ?.send({ ...packet, notice: peerNotice, receipt: "peer" });
    await vi.waitFor(() => expect(peerApply).toHaveBeenCalledOnce());
    expect(peerApply).toHaveBeenCalledWith(peerNotice, expect.any(AbortSignal));

    expect({
      published: publish.mock.calls.length,
      aborted: signal.aborted,
      acknowledgements,
    }).toEqual({
      published: 0,
      aborted: true,
      acknowledgements: [[2, "peer"]],
    });
    expect(peer.lifetime.aborted).toBe(false);
    peerCaller.abort();
    await expect(peerDelivery).resolves.toBeUndefined();
    nativeClose.resolve();
    await closing;
    await expect(deliver).resolves.toBe("cancelled");
  } finally {
    releaseRead.resolve();
    nativeClose.resolve();
    caller.abort();
    peerCaller.abort();
    await Promise.all([
      closing ?? owner.close(),
      peer.close(),
      deliver,
      peerDelivery,
    ]);
  }
}
