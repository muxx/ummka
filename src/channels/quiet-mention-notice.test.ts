import { expect, test } from "vitest";
import { quietMentionNotice } from "./quiet-mention-notice.ts";

test("the notice uses the inclusive server limit even with confirmations disabled", () => {
  const policy = {
    channelPermission: "allowed" as const,
    settings: {
      maxNotificationsPerChannel: "12",
      confirmNotifications: false,
      ldapGroups: false,
      customGroups: false,
    },
  };
  const display = (count?: number) =>
    quietMentionNotice("en", ["@here", "@all"], policy, count);
  expect(display()).toBe("");
  expect(display(11)).toBe("");
  for (const count of [12, 13])
    expect(display(count)).toContain(`member count (${count})`);
  expect(
    quietMentionNotice(
      "ru",
      ["@all"],
      { ...policy, channelPermission: "unknown" },
      12,
    ),
  ).toBe("");
  expect(
    quietMentionNotice(
      "ru",
      ["@all"],
      { ...policy, channelPermission: "denied" },
      undefined,
    ),
  ).toContain("нет права");
});
