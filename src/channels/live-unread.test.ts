import { expect, test } from "vitest";
import type { ChannelPostChange } from "../mattermost/account-channel-events.ts";
import { createLiveUnread } from "./live-unread.ts";

const post = (id: string, createAt = 20, userId = "peer") => ({
  id,
  createAt,
  userId,
  rootId: null,
});
const event = (
  postId: string,
  kind: ChannelPostChange["kind"] = "created",
): ChannelPostChange => ({
  ...(kind === "created"
    ? { kind, audience: { mentioned: false, following: false } }
    : { kind }),
  postId,
  channelId: "room",
  rootId: null,
});

test("only new, committed foreign posts join the boundary of the visible visit", () => {
  const unread = createLiveUnread();
  const old = post("old", 10);
  const own = post("mine", 20, "me");
  const a = post("a", 20);
  const b = post("b", 21);
  unread.record(
    [
      event("old"),
      event("mine"),
      event("older"),
      event("a"),
      event("missing"),
      event("edited", "edited"),
    ],
    [a, old, own, post("edited"), post("older", 3), b],
    [old],
    "me",
    true,
    true,
  );
  expect(unread.getSnapshot()).toEqual({
    boundary: new Map([["a", { createAt: 20, rootId: null }]]),
    fresh: new Map([["a", { createAt: 20, rootId: null }]]),
  });
  unread.record(
    [event("b"), event("a", "deleted"), event("a")],
    [a, b],
    [],
    "me",
    true,
    true,
  );
  expect(unread.getSnapshot()).toEqual({
    boundary: new Map([["b", { createAt: 21, rootId: null }]]),
    fresh: new Map([["b", { createAt: 21, rootId: null }]]),
  });
  unread.dismissJump();
  unread.record([event("b")], [b], [], "me", true, true);
  expect(unread.getSnapshot()).toEqual({
    boundary: new Map([["b", { createAt: 21, rootId: null }]]),
    fresh: new Map(),
  });
});

test("jump keeps the divider until the reader reaches the end and a new episode begins", () => {
  const unread = createLiveUnread();
  const add = (id: string, readingAway = true) => {
    unread.record([event(id)], [post(id)], [], "me", readingAway, true);
  };
  add("a");
  unread.dismissJump();
  add("b");
  expect(unread.getSnapshot()).toEqual({
    boundary: new Map([
      ["a", { createAt: 20, rootId: null }],
      ["b", { createAt: 20, rootId: null }],
    ]),
    fresh: new Map([["b", { createAt: 20, rootId: null }]]),
  });
  unread.readEnd();
  add("c", false);
  add("c");
  expect(unread.getSnapshot()).toEqual({
    boundary: new Map([
      ["a", { createAt: 20, rootId: null }],
      ["b", { createAt: 20, rootId: null }],
    ]),
    fresh: new Map(),
  });
  add("d");
  expect(unread.getSnapshot()).toEqual({
    boundary: new Map([["d", { createAt: 20, rootId: null }]]),
    fresh: new Map([["d", { createAt: 20, rootId: null }]]),
  });
  expect(createLiveUnread().getSnapshot()).toEqual({
    boundary: new Map(),
    fresh: new Map(),
  });
});

test("scope limits remove unseen destinations and reaching the end interrupts a pending delivery", () => {
  const unread = createLiveUnread();
  const pending = unread.afterReading(true);
  unread.readEnd();
  expect(pending()).toBe(false);
  const replacement = unread.afterReading(true);
  const a = { ...post("a"), rootId: "thread" };
  const b = post("b", 22);
  unread.record(
    [event("a"), event("b")],
    [a, b],
    [],
    "me",
    replacement(),
    true,
  );
  unread.restrict({ kind: "unavailable", postId: "thread" });
  expect([...unread.getSnapshot().fresh.keys()]).toEqual(["b"]);
  unread.restrict({ kind: "cutoff", time: 22 });
  expect(unread.getSnapshot().fresh.size).toBe(0);
});

test("an unmounted destination keeps the signed page order for equal timestamps", () => {
  const unread = createLiveUnread();
  unread.record(
    [event("a"), event("b")],
    [post("b"), post("a")],
    [],
    "me",
    true,
    true,
  );
  expect([...unread.getSnapshot().fresh.keys()]).toEqual(["b", "a"]);
});

test.each([true, false])(
  "a deleted root retires its unread replies with another destination remaining: %s",
  (survivor) => {
    const unread = createLiveUnread();
    const reply = { ...post("reply"), rootId: "root" };
    const other = post("neighbor", 21);
    unread.record(
      [event("reply"), ...(survivor ? [event("neighbor")] : [])],
      [reply, other],
      [],
      "me",
      true,
      true,
    );
    unread.record([event("root", "deleted")], [], [], "me", true, true);
    const expected = survivor ? ["neighbor"] : [];
    const { boundary, fresh } = unread.getSnapshot();
    expect([...boundary.keys()]).toEqual(expected);
    expect([...fresh.keys()]).toEqual(expected);
  },
);

test("a reply and its root are ineligible when their packet deletes the root", () => {
  const unread = createLiveUnread();
  const reply = { ...post("reply"), rootId: "root" };
  unread.record(
    [
      event("root"),
      event("reply"),
      event("neighbor"),
      event("root", "deleted"),
    ],
    [post("root", 19), reply, post("neighbor", 21)],
    [],
    "me",
    true,
    true,
  );
  expect([...unread.getSnapshot().fresh.keys()]).toEqual(["neighbor"]);
});

test("distinct signed deliveries remain unread when the first committed latest page already contains the whole burst", () => {
  const unread = createLiveUnread();
  const previous = [post("old", 10)];
  const first = post("first", 20);
  const second = post("second", 21);
  const third = post("third", 22);
  const burst = [first, second, third];
  unread.record([event("first")], burst, previous, "me", true, true);
  unread.record(
    [event("second"), event("third")],
    burst,
    burst,
    "me",
    true,
    true,
  );
  unread.record(
    [event("first", "deleted")],
    [],
    [second, third],
    "me",
    true,
    true,
  );
  expect([...unread.getSnapshot().fresh.keys()]).toEqual(["second", "third"]);
});

test("reaching the end retires rows still waiting for their signed address", () => {
  const unread = createLiveUnread();
  const first = post("first", 20);
  const later = post("later", 21);
  const tail = [first, later];
  unread.record([event("first")], tail, [], "me", true, true);
  unread.readEnd();
  unread.record([event("later")], tail, tail, "me", true, true);
  expect([...unread.getSnapshot().boundary.keys()]).toEqual(["first"]);
  expect(unread.getSnapshot().fresh.size).toBe(0);
});

test("a latest page cannot make older cached rows eligible without a new address in that part of the page", () => {
  const unread = createLiveUnread();
  const cached = post("cached", 20);
  const first = post("first", 30);
  const later = post("later", 40);
  const latest = [cached, first, later];
  unread.record([event("first")], latest, [], "me", true, false);
  unread.record(
    [event("cached"), event("later")],
    latest,
    latest,
    "me",
    true,
    true,
  );
  expect([...unread.getSnapshot().fresh.keys()]).toEqual(["first", "later"]);
});

test("a signed address still counts after the confirmed post leaves the latest page", () => {
  const unread = createLiveUnread();
  const first = post("first", 100);
  const pending = post("pending", 101);
  const previous = [first, pending];
  const latest = Array.from({ length: 60 }, (_, i) => post(`new${i}`, 200 + i));
  unread.record([event(first.id)], previous, [], "me", true, true);
  unread.record(
    [event(pending.id), ...latest.map(({ id }) => event(id))],
    latest,
    previous,
    "me",
    true,
    true,
  );
  unread.record([event(first.id, "deleted")], [], latest, "me", true, true);
  expect([...unread.getSnapshot().fresh.keys()]).toEqual([
    pending.id,
    ...latest.map(({ id }) => id),
  ]);
});

test("equal timestamps keep the confirmed order after one address is delayed across several pages", () => {
  const unread = createLiveUnread();
  const first = post("first", 100);
  const older = post("older", 101);
  const later = post("later", 101);
  const another = post("another", 102);
  const firstPage = [first, older, later];
  unread.record([event(first.id)], firstPage, [], "me", true, true);
  unread.record([event(later.id)], [later], firstPage, "me", true, true);
  unread.record(
    [event(another.id), event(older.id)],
    [another],
    [later],
    "me",
    true,
    true,
  );
  unread.record([event(first.id, "deleted")], [], [another], "me", true, true);
  expect([...unread.getSnapshot().fresh.keys()]).toEqual([
    older.id,
    later.id,
    another.id,
  ]);
});

test.each(["deleted", "cutoff", "unavailable", "read", "wrongRoot"] as const)(
  "an evicted pending reply stays excluded after %s",
  (reason) => {
    const unread = createLiveUnread();
    const first = post("first", 100);
    const pending = { ...post("pending", 101), rootId: "root" };
    const next = post("next", 102);
    const previous = [first, pending];
    unread.record([event(first.id)], previous, [], "me", true, true);
    if (reason === "cutoff") unread.restrict({ kind: "cutoff", time: 101 });
    if (reason === "unavailable")
      unread.restrict({ kind: "unavailable", postId: pending.rootId });
    if (reason === "read") unread.readEnd();
    unread.record(
      [
        {
          ...event(pending.id),
          rootId: reason === "wrongRoot" ? "otherRoot" : pending.rootId,
        },
        ...(reason === "deleted" ? [event(pending.rootId, "deleted")] : []),
        event(next.id),
      ],
      [next],
      previous,
      "me",
      true,
      true,
    );
    expect(unread.getSnapshot().fresh.has(pending.id)).toBe(false);
    expect(unread.getSnapshot().fresh.has(next.id)).toBe(true);
  },
);
