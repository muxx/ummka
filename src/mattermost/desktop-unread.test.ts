import { expect, test } from "vitest";
import { desktopChannelUnread, dockLabel } from "./desktop-unread.ts";

test("the Dock tile combines accounts and gives mentions precedence", () => {
  const unread = { mentions: 0, unread: true };
  expect(dockLabel([])).toBeUndefined();
  expect(dockLabel([unread])).toBe("•");
  expect(
    dockLabel([
      unread,
      { mentions: 120, unread: true },
      { mentions: 3, unread: true },
    ]),
  ).toBe("123");
});
test("collapsed root counts exclude muted, archived and deactivated conversations", () => {
  const base = {
    channel: { deleteAt: 0, totalMsgCount: 51, totalMsgCountRoot: 21 },
    membership: {
      msgCount: 40,
      msgCountRoot: 19,
      mentionCount: 5,
      mentionCountRoot: 1,
    },
  };
  const rows = [
    base,
    { ...base, channel: { ...base.channel, deleteAt: 1 } },
    {
      ...base,
      membership: {
        ...base.membership,
        notifyProps: { markUnread: "mention" },
      },
    },
    { ...base, channel: { ...base.channel, type: "D", name: "old" } },
  ];
  expect(desktopChannelUnread(rows, "me", new Set(), true)).toEqual({
    mentions: 1,
    unread: true,
  });
  expect(desktopChannelUnread(rows, "me", new Set(), false)).toEqual({
    mentions: 5,
    unread: true,
  });
});
