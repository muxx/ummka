import { expect, test, vi } from "vitest";
import type { RecentEmoji } from "../mattermost/account-recent-emoji.ts";
import {
  type ComposerEmojiHistoryAccount,
  composerEmojiHistory,
} from "./composer-emoji-history.ts";

const old = { kind: "standard", name: "wave" } as const;
const variant = { kind: "standard", name: "+1_dark_skin_tone" } as const;
const custom = {
  kind: "custom",
  id: "m".repeat(26),
  name: "same_name",
} as const;

function fixture() {
  return {
    readRecentEmoji: vi.fn<ComposerEmojiHistoryAccount["readRecentEmoji"]>(),
    rememberRecentEmoji:
      vi.fn<ComposerEmojiHistoryAccount["rememberRecentEmoji"]>(),
  };
}

test("a late read cannot undo two ordered insertions across picker instances", async () => {
  const account = fixture();
  let unblockRead!: (entries: RecentEmoji[]) => void;
  let unblockWrite!: () => void;
  account.readRecentEmoji
    .mockResolvedValueOnce([old])
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          unblockRead = resolve;
        }),
    )
    .mockResolvedValue([custom, variant, old]);
  account.rememberRecentEmoji
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          unblockWrite = resolve;
        }),
    )
    .mockResolvedValue();
  const first = composerEmojiHistory(account);
  await first.refresh();
  const stale = first.refresh();
  await vi.waitFor(() =>
    expect(account.readRecentEmoji).toHaveBeenCalledTimes(2),
  );

  const next = composerEmojiHistory(account);
  expect(next).toBe(first);
  first.remember(variant);
  next.remember(custom);
  const opening = next.refresh();
  await vi.waitFor(() =>
    expect(account.rememberRecentEmoji).toHaveBeenCalledExactlyOnceWith(
      variant,
    ),
  );
  expect(account.readRecentEmoji).toHaveBeenCalledTimes(2);
  expect(next.getSnapshot()).toEqual([old]);
  unblockWrite();
  await opening;
  expect(account.rememberRecentEmoji.mock.calls.flat()).toEqual([
    variant,
    custom,
  ]);
  expect(account.readRecentEmoji).toHaveBeenCalledTimes(3);
  expect(next.getSnapshot()).toEqual([custom, variant, old]);
  unblockRead([old]);
  await stale;
  expect(next.getSnapshot()).toEqual([custom, variant, old]);
});

test("a failed write and read preserve the confirmed list and do not affect another account", async () => {
  const account = fixture();
  account.readRecentEmoji
    .mockResolvedValueOnce([custom])
    .mockRejectedValue("history_storage_unavailable");
  account.rememberRecentEmoji.mockRejectedValue("history_storage_unavailable");
  const history = composerEmojiHistory(account);
  await history.refresh();
  history.remember(variant);
  await history.refresh();
  expect(history.getSnapshot()).toEqual([custom]);

  const peer = fixture();
  const otherCustom = { ...custom, id: "n".repeat(26) };
  peer.readRecentEmoji.mockResolvedValue([otherCustom]);
  const other = composerEmojiHistory(peer);
  await other.refresh();
  expect(other.getSnapshot()).toEqual([otherCustom]);
  expect(peer.rememberRecentEmoji).not.toHaveBeenCalled();
  expect(history.getSnapshot()).toEqual([custom]);
});

test("quick reactions keep their snapshot when the visible entries are unchanged", async () => {
  const account = fixture();
  const history = composerEmojiHistory(account);
  account.readRecentEmoji.mockResolvedValueOnce([old, custom, variant]);
  await history.refresh();
  const initial = history.getQuickReactions();
  expect(initial).toEqual([old, custom, variant]);
  account.readRecentEmoji.mockResolvedValueOnce([
    { ...old },
    { ...custom },
    { ...variant },
  ]);
  await history.refresh();
  expect(history.getQuickReactions()).toBe(initial);
  const later = { kind: "standard", name: "eyes" } as const;
  account.readRecentEmoji.mockResolvedValueOnce([old, custom, variant, later]);
  await history.refresh();
  expect(history.getQuickReactions()).toBe(initial);
  expect(history.getSnapshot()).toEqual([old, custom, variant, later]);
  const replacement = { ...custom, id: "n".repeat(26) };
  account.readRecentEmoji.mockResolvedValueOnce([old, replacement, variant]);
  await history.refresh();
  expect(history.getQuickReactions()).toEqual([old, replacement, variant]);
  account.readRecentEmoji.mockResolvedValueOnce([replacement, old, variant]);
  await history.refresh();
  expect(history.getQuickReactions()).toEqual([replacement, old, variant]);
  account.readRecentEmoji.mockResolvedValueOnce([old]);
  await history.refresh();
  expect(history.getQuickReactions()).toEqual([old]);
});
