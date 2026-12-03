import { expect, test, vi } from "vitest";
import type {
  ChannelEventNotice,
  ChannelPostChange,
} from "./account-channel-events.ts";
import { createEditorTyping } from "./editor-typing.ts";

const channelId = "c".repeat(26);
const otherChannel = "d".repeat(26);
const firstRoot = "r".repeat(26);
const nextRoot = "n".repeat(26);
const alice = "a".repeat(26);
const bob = "b".repeat(26);
const postId = "p".repeat(26);
const interval = "2500";

function typing(
  userId: string,
  rootId: string | null = null,
  channel = channelId,
  ageMs = 0,
): ChannelEventNotice {
  return { kind: "typing", channelId: channel, userId, rootId, ageMs };
}

function created(rootId: string | null, authorId?: string): ChannelPostChange {
  return {
    kind: "created",
    channelId,
    rootId,
    postId,
    authorId,
    notification: {},
    audience: { mentioned: false, following: false },
  };
}

function clock() {
  let time = 0;
  const jobs: {
    scheduled: number;
    delay: number;
    run: () => void;
    stopped: boolean;
  }[] = [];
  return {
    jobs,
    now: () => time,
    after(delay: number, run: () => void) {
      const job = { scheduled: time + delay, delay, run, stopped: false };
      jobs.push(job);
      return () => {
        job.stopped = true;
      };
    },
    advanceTo(target: number) {
      time = target;
      for (const job of jobs) {
        if (job.stopped || job.scheduled > time) continue;
        job.stopped = true;
        job.run();
      }
    },
  };
}

test("same-millisecond authors and separate editor addresses keep independent deadlines", () => {
  const owner = new AbortController();
  const time = clock();
  const store = createEditorTyping(owner.signal, time);
  const main = store.view({ channelId });
  const other = store.view({ channelId: otherChannel });
  const first = store.view({ channelId, rootId: firstRoot });
  const next = store.view({ channelId, rootId: nextRoot });
  const notify = vi.fn();
  const unsubscribe = main.subscribe(notify);
  for (const signal of [
    typing(alice),
    typing(bob),
    typing(alice, firstRoot),
    typing(bob, nextRoot),
    typing(alice, null, otherChannel),
  ])
    store.apply(signal, interval);
  expect([
    main.snapshot(),
    first.snapshot(),
    next.snapshot(),
    other.snapshot(),
  ]).toEqual([[alice, bob], [alice], [bob], [alice]]);
  const active = main.snapshot();
  expect(notify).toHaveBeenCalledTimes(2);
  time.advanceTo(1200);
  store.apply(typing(alice), interval);
  store.apply(typing(bob, nextRoot), interval);
  time.jobs[0].run();
  expect(main.snapshot()).toBe(active);
  expect(notify).toHaveBeenCalledTimes(2);
  time.advanceTo(2500);
  expect([
    main.snapshot(),
    first.snapshot(),
    next.snapshot(),
    other.snapshot(),
  ]).toEqual([[alice], [], [bob], []]);
  expect(notify).toHaveBeenCalledTimes(3);
  time.advanceTo(3700);
  expect([main.snapshot(), next.snapshot()]).toEqual([[], []]);
  expect(notify).toHaveBeenCalledTimes(4);
  unsubscribe();
  owner.abort();
});

test("a created reply stops only its author in that thread and a new signal starts again", () => {
  const owner = new AbortController();
  const time = clock();
  const store = createEditorTyping(owner.signal, time);
  const main = store.view({ channelId });
  const thread = store.view({ channelId, rootId: firstRoot });
  for (const signal of [
    typing(alice),
    typing(alice, firstRoot),
    typing(bob, firstRoot),
  ])
    store.apply(signal, interval);
  const before = thread.snapshot();
  store.apply(
    {
      kind: "posts",
      changes: [
        created(firstRoot),
        { kind: "edited", channelId, postId, rootId: firstRoot },
        { kind: "deleted", channelId, postId, rootId: firstRoot },
      ],
    },
    interval,
  );
  expect(thread.snapshot()).toBe(before);
  store.apply(
    { kind: "posts", changes: [created(firstRoot, alice)] },
    interval,
  );
  expect(thread.snapshot()).toEqual([bob]);
  expect(main.snapshot()).toEqual([alice]);
  store.apply(typing(alice, firstRoot), interval);
  time.jobs[1].run();
  expect(thread.snapshot()).toEqual([bob, alice]);
  owner.abort();
});

test("unknown policy, reconciled sockets and account retirement clear old signals", () => {
  const owner = new AbortController();
  const nextOwner = new AbortController();
  const time = clock();
  const old = createEditorTyping(owner.signal, time),
    next = createEditorTyping(nextOwner.signal, time);
  const current = old.view({ channelId, rootId: firstRoot });
  const replacement = next.view({ channelId, rootId: firstRoot });
  old.apply(typing(alice, firstRoot), null);
  expect(time.jobs).toEqual([]);
  old.apply(typing(alice, firstRoot), interval);
  old.apply({ kind: "reconcile" }, interval);
  expect(current.snapshot()).toEqual([]);
  old.apply(typing(bob, firstRoot), interval);
  time.jobs[0].run();
  expect(current.snapshot()).toEqual([bob]);
  old.apply(typing(alice, firstRoot), null);
  expect(current.snapshot()).toEqual([]);
  old.apply(typing(bob, firstRoot), interval);
  owner.abort();
  next.apply(typing(alice, firstRoot), interval);
  time.jobs[2].run();
  old.apply(typing(bob, firstRoot), interval);
  expect(current.snapshot()).toEqual([]);
  expect(replacement.snapshot()).toEqual([alice]);
  nextOwner.abort();
});

test("a valid int64 interval schedules within the browser limit without early expiry", () => {
  const owner = new AbortController();
  const time = clock();
  const store = createEditorTyping(owner.signal, time);
  const main = store.view({ channelId });
  store.apply(typing(alice), "9223372036854775807");
  expect(time.jobs[0].delay).toBe(2_147_483_647);
  time.advanceTo(2_147_483_647);
  expect(main.snapshot()).toEqual([alice]);
  expect(time.jobs[1].delay).toBe(2_147_483_647);
  owner.abort();
  expect(time.jobs[1].stopped).toBe(true);
});

test("ordered typing only uses the remaining age budget of its exact editor", () => {
  const owner = new AbortController();
  const time = clock();
  const store = createEditorTyping(owner.signal, time);
  const main = store.view({ channelId });
  const thread = store.view({ channelId, rootId: firstRoot });
  const changes = vi.fn();
  thread.subscribe(changes);

  store.apply(typing(alice), interval);
  store.apply(typing(bob, firstRoot, channelId, 1750), interval);
  expect(time.jobs.map((job) => job.delay)).toEqual([2500, 750]);
  expect([main.snapshot(), thread.snapshot()]).toEqual([[alice], [bob]]);

  store.apply(typing(alice, firstRoot, channelId, 2600), interval);
  store.apply(typing(bob, firstRoot, channelId, 2500), interval);
  expect([main.snapshot(), thread.snapshot()]).toEqual([[alice], [bob]]);
  expect(changes).toHaveBeenCalledOnce();
  expect(time.jobs).toHaveLength(2);

  time.advanceTo(749);
  store.apply(
    { kind: "posts", changes: [created(firstRoot, alice)] },
    interval,
  );
  expect(thread.snapshot()).toEqual([bob]);
  time.advanceTo(750);
  expect([main.snapshot(), thread.snapshot()]).toEqual([[alice], []]);
  store.apply(typing(bob, firstRoot, channelId, 2200), interval);
  expect(time.jobs.at(-1)?.delay).toBe(300);
  store.apply({ kind: "posts", changes: [created(firstRoot, bob)] }, interval);
  expect([main.snapshot(), thread.snapshot()]).toEqual([[alice], []]);
  expect(time.jobs.at(-1)?.stopped).toBe(true);
  owner.abort();
});
