import { expect, test } from "vitest";
import type { SavedThread } from "./read-saved-thread.ts";
import { detachedOpeningEdge } from "./thread-opening-selection.ts";
import {
  linkedReplyFallback,
  linkedReplyPlacement,
} from "./thread-page-policy.ts";
import { localRoot, reply } from "./workspace-thread.test-utils.ts";

const link = { ...reply, messageSource: null };
// Replies with the same timestamp are ordered by ID.
const earlier = { ...link, id: "a".repeat(26) };
const later = { ...link, id: "z".repeat(26) };
const end = { kind: "end" } as const;
const restricted = { kind: "restricted" } as const;
const empty: SavedThread = {
  kind: "ready",
  root: localRoot(),
  replies: [],
  up: end,
  down: end,
};

test("missing membership requires a retry only for linked reads", () => {
  const missing = { kind: "missing" } as const;
  expect(linkedReplyFallback(missing, undefined, true)).toBeUndefined();
  expect(linkedReplyFallback(missing, link, true)).toEqual({
    kind: "retry",
    link,
  });
  expect(
    linkedReplyFallback({ kind: "unavailable", reason: "reply" }, link, true),
  ).toBeUndefined();
});

test("a nonempty response or a matching local page follows normal paging", () => {
  expect(
    linkedReplyFallback({ ...empty, replies: [later] }, link, false),
  ).toBeUndefined();
  expect(
    linkedReplyFallback({ ...empty, replies: [link] }, link, true),
  ).toBeUndefined();
});

test.each<[string, Partial<SavedThread>, boolean]>([
  ["confirmed empty", {}, false],
  ["confirmed older", { replies: [earlier] }, false],
  ["newer", { replies: [later] }, true],
  ["restricted above", { up: restricted }, true],
  ["restricted below", { down: restricted }, true],
  ["pending", { down: { kind: "pendingTail", cursor: null } }, true],
])(
  "a disjoint %s window keeps the selected reply",
  (_name, overrides, verify) => {
    const window = { ...empty, ...overrides };
    expect(linkedReplyFallback(window, link, true)).toEqual({
      kind: "keep",
      link,
      root: empty.root,
      verify,
    });
  },
);

test("the selected reply appears once at either boundary or between visible rows", () => {
  const edges = { up: {}, down: {} };
  const boundary = { cursor: link };
  expect(linkedReplyPlacement({ up: boundary, down: {} }, [link], link)).toBe(
    "present",
  );
  expect(linkedReplyPlacement({ up: boundary, down: {} }, [later], link)).toBe(
    "retain",
  );
  expect(
    linkedReplyPlacement({ up: {}, down: boundary }, [earlier], link),
  ).toBe("retain");
  const rows = [earlier, later];
  expect(linkedReplyPlacement(edges, rows, link)).toBe("retain");
  expect(
    linkedReplyPlacement(edges, rows, link, (row) => row.id !== earlier.id),
  ).toBe("disjoint");
  expect(linkedReplyPlacement(edges, [], link)).toBe("disjoint");
});

test("only disjoint unread windows with an actionable start wait for their peer", () => {
  const remote = { kind: "remote", cursor: later } as const;
  const time = { kind: "time", fromCreateAt: earlier.createAt + 1 } as const;
  const tail = { ...empty, up: remote, replies: [later] };
  expect(detachedOpeningEdge(tail, earlier)).toBe(remote);
  expect(
    detachedOpeningEdge({ ...tail, down: remote }, earlier),
  ).toBeUndefined();
  expect(
    detachedOpeningEdge({ ...tail, up: time, down: remote }, earlier),
  ).toBe(time);
  for (const up of [restricted, end, { kind: "local" as const, cursor: later }])
    expect(detachedOpeningEdge({ ...tail, up }, earlier)).toBeUndefined();
  expect(detachedOpeningEdge(tail, later)).toBeUndefined();
  expect(
    detachedOpeningEdge({ ...tail, replies: [] }, earlier),
  ).toBeUndefined();
  expect(detachedOpeningEdge({ kind: "missing" }, earlier)).toBeUndefined();
  expect(
    detachedOpeningEdge({ kind: "unavailable", reason: "team" }, earlier),
  ).toBeUndefined();
});
