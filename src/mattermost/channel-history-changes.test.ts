import { expect, test, vi } from "vitest";
import { createChannelHistoryChanges } from "./channel-history-changes.ts";

test("an outstanding commit reaches remaining account views but never a new login", async () => {
  const author = createChannelHistoryChanges("account");
  const peer = createChannelHistoryChanges("account");
  const receive = vi.fn();
  const prior = vi.fn();
  author.subscribe("channel", prior);
  peer.subscribe("channel", receive);
  const emit = () =>
    author.notifyAccess("channel", undefined, { kind: "body", postId: "post" });
  author.close();
  emit();
  expect(receive).toHaveBeenCalledOnce();
  expect(prior).not.toHaveBeenCalled();
  peer.close();
  const next = createChannelHistoryChanges("account");
  const afterLogin = vi.fn();
  next.subscribe("channel", afterLogin);
  emit();
  expect(afterLogin).not.toHaveBeenCalled();
  next.close();
});

test("a failed local write releases the account queue", async () => {
  const first = createChannelHistoryChanges("account");
  const second = createChannelHistoryChanges("account");
  const failed = new Error("storage");
  const trace: string[] = [];
  const write = first.publishAfterCommit(async () => {
    trace.push("first");
    throw failed;
  });
  const queued = second.publishAfterCommit(async () => {
    trace.push("second");
    return "saved";
  });
  await expect(write).rejects.toBe(failed);
  await expect(queued).resolves.toBe("saved");
  expect(trace).toEqual(["first", "second"]);
  first.close();
  second.close();
});

test("opening quotes follow the source channel across windows of the same account", () => {
  const opening = createChannelHistoryChanges("account");
  const source = createChannelHistoryChanges("account");
  const allowed = opening.observeQuoteSource("releases");
  source.notifyAccess("elsewhere", undefined, { kind: "body", postId: "post" });
  expect(allowed()).toBe(true);
  source.sourceChanged("releases", { kind: "left" });
  expect(allowed()).toBe(false);
  const rechecked = opening.observeQuoteSource("releases");
  source.reconcileSources({ kind: "roster", teams: new Set() });
  expect(rechecked()).toBe(false);
  const offline = opening.observeQuoteSource("direct");
  opening.close();
  expect(offline()).toBe(false);
  source.close();
});
