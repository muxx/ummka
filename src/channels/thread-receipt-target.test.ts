import { expect, test } from "vitest";
import { threadReceiptTarget } from "./thread-receipt-target.ts";

const verifiedEnd = { id: "last", createAt: 10 };
const arrival = { id: "live", createAt: 10 };
const event = { arrival, readThrough: 9 };
const mention = { kind: "mention", at: 10 } as const;

test("only an arrival after the known read boundary replaces an entry receipt", () => {
  for (const readThrough of [undefined, 10, 11]) {
    expect(threadReceiptTarget({ arrival, readThrough })).toEqual({
      limit: undefined,
      liveReply: undefined,
      replyToRead: undefined,
      readTarget: "entry",
    });
  }
  expect(threadReceiptTarget({ ...event, verifiedEnd })).toEqual({
    limit: undefined,
    liveReply: arrival,
    replyToRead: arrival,
    readTarget: "live",
  });
});

test("a link stays bounded even when another reply arrives at the same time", () => {
  const linked = { ...event, linkedId: "target" };
  expect(threadReceiptTarget(linked)).toEqual({
    limit: "target",
    liveReply: arrival,
    replyToRead: undefined,
    readTarget: "entry",
  });
  expect(threadReceiptTarget({ ...linked, verifiedEnd })).toEqual({
    limit: "last",
    liveReply: arrival,
    replyToRead: verifiedEnd,
    readTarget: "last",
  });
});

test("a verified end needs a newer timestamp or a pending receipt", () => {
  for (const lastViewedAt of [undefined, 10, 11]) {
    const input = { verifiedEnd, lastViewedAt };
    expect(threadReceiptTarget(input).readTarget).toBe("entry");
    expect(
      threadReceiptTarget({
        ...input,
        pendingEnd: { kind: "reply", at: 10 },
      }).readTarget,
    ).toBe("last");
  }
  expect(threadReceiptTarget({ verifiedEnd, lastViewedAt: 0 }).readTarget).toBe(
    "last",
  );
});

test("mention recovery has its own key only at the matching timestamp", () => {
  const input = { verifiedEnd, lastViewedAt: 10, pendingEnd: mention };
  expect(threadReceiptTarget(input).readTarget).toBe("mention:last");
  expect(threadReceiptTarget({ ...input, ...event }).readTarget).toBe(
    "mention:live",
  );
  expect(
    threadReceiptTarget({
      ...input,
      ...event,
      arrival: { ...arrival, createAt: 11 },
    }).readTarget,
  ).toBe("live");
});
