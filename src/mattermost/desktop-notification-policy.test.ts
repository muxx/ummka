import { expect, test } from "vitest";
import { desktopNotificationDecision } from "./desktop-notification-policy.ts";
import { receiverMentionKeys } from "./receiver-mention-keys.ts";

type Input = Parameters<typeof desktopNotificationDecision>[0];

const root = "r".repeat(26);
const event = (
  mentioned: boolean | null,
  following: boolean | null,
  rootId: string | null = null,
) => ({ rootId, audience: { mentioned, following } });

function decide(overrides: Partial<Input>) {
  return desktopNotificationDecision({
    channelType: "O",
    collapsedThreads: true,
    account: {},
    membership: {},
    mentionKeys: [],
    change: event(false, false),
    post: { message: "Ordinary incoming message" },
    ...overrides,
  });
}

test.each([
  [{ membership: null }, "membership-unknown"],
  [{ membership: { markUnread: "mention" }, status: "dnd" }, "channel-muted"],
  [{ status: "dnd", membership: { desktop: "none" } }, "user-status"],
  [{ status: "ooo" }, "user-status"],
  [
    { membership: { desktop: "none" }, account: { desktop: "all" } },
    "level-none",
  ],
  [
    { membership: { desktop: "all" }, account: { desktop: "none" } },
    "eligible",
  ],
  [
    { membership: { desktop: "default" }, account: { desktop: "none" } },
    "level-none",
  ],
  [{ change: event(null, null) }, "eligible"],
  [{ channelType: "D", account: { desktop: "mention" } }, "eligible"],
  [{ channelType: "G", account: { desktop: "mention" } }, "eligible"],
] satisfies [Partial<Input>, string][])(
  "applies membership and desktop controls %j",
  (input, expected) => {
    expect(decide(input)).toBe(expected);
  },
);

test.each(["O", "P"] as const)(
  "uses positive signed audience flags in ordinary %s channels",
  (channelType) => {
    const member = {
      channelType,
      membership: { desktop: "mention" },
      post: { message: "An @robin in an ordinary channel" },
      mentionKeys: [{ key: "@robin" }],
    };
    expect(decide({ ...member, change: event(null, null) })).toBe(
      "not-mentioned",
    );
    expect(decide({ ...member, change: event(true, null) })).toBe("eligible");
    expect(decide({ ...member, change: event(null, true, root) })).toBe(
      "eligible",
    );
    expect(decide({ ...member, change: event(false, false, root) })).toBe(
      "not-mentioned",
    );
  },
);

test("requires a confirmed follower for collapsed replies at level all", () => {
  expect(decide({ change: event(true, false, root) })).toBe("not-following");
  expect(decide({ change: event(true, null, root) })).toBe("not-following");
  expect(decide({ change: event(null, true, root) })).toBe("eligible");
  expect(
    decide({ collapsedThreads: false, change: event(true, false, root) }),
  ).toBe("eligible");
});

test("applies explicit group mentions on the same message that inherited all accepts", () => {
  const group: Partial<Input> = {
    channelType: "G",
    account: { desktop: "mention" },
    mentionKeys: [{ key: "@robin" }],
    post: { message: "[Check the release](https://example.test/@robin)" },
    change: event(true, true),
  };
  expect(decide(group)).toBe("eligible");
  expect(decide({ ...group, membership: { desktop: "mention" } })).toBe(
    "not-explicitly-mentioned",
  );
});

test("a group notification uses the receiving account's prepared keys and visible card fields", () => {
  const base: Partial<Input> = {
    channelType: "G",
    membership: { desktop: "mention" },
    change: event(false, false, root),
    post: {
      message: "[Release details](https://example.test/)",
      props: { attachments: [{ fields: [{ value: "Ask @NORTH" }] }] },
    },
  };
  const robin = receiverMentionKeys({ username: "robin", notifyProps: {} }, [
    "north",
  ]);
  const lou = receiverMentionKeys({ username: "lou", notifyProps: {} }, [
    "south",
  ]);
  expect(decide({ ...base, mentionKeys: robin.keys })).toBe("eligible");
  expect(
    decide({ ...base, mentionKeys: lou.keys, change: event(true, true, root) }),
  ).toBe("not-explicitly-mentioned");
});

test.each([
  ["default", "false", "not-explicitly-mentioned"],
  ["default", "true", "eligible"],
  ["on", "true", "not-explicitly-mentioned"],
  ["off", "false", "eligible"],
])(
  "group broadcast override %s with account channel=%s",
  (override, channel, expected) => {
    const receiver = receiverMentionKeys(
      { username: "robin", notifyProps: { channel, mentionKeys: "@here" } },
      [],
    );
    expect(
      decide({
        channelType: "G",
        account: { channel },
        membership: { desktop: "mention", ignoreChannelMentions: override },
        mentionKeys: receiver.keys,
        post: { message: "Review @here" },
      }),
    ).toBe(expected);
  },
);
