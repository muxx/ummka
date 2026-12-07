// @vitest-environment jsdom
import { expect, test, vi } from "vitest";
import type { AccountEventSource } from "./account-event-connections.ts";
import {
  type DesktopNotificationPlatform,
  desktopNotifications,
} from "./desktop-notifications.ts";

test("switching readers and signing out only affects that recipient's notifications", async () => {
  const post = vi
    .fn<DesktopNotificationPlatform["post"]>()
    .mockResolvedValue(true);
  const clear = vi
    .fn<DesktopNotificationPlatform["clear"]>()
    .mockResolvedValue();
  const notifications = desktopNotifications("en", {
    authorize: async () => true,
    badgesEnabled: async () => false,
    setBadgeLabel: async () => {},
    hasOtherLogin: async () => true,
    canPlayAudio: async () => false,
    deliveredPosts: async () => [],
    deliveredRecipients: async () => [],
    post,
    clear,
  });
  const change = {
    kind: "created",
    channelId: "channel",
    postId: "post",
    rootId: null,
    audience: { mentioned: true, following: false },
    notification: {},
  } as const;
  const open = (server: string, rid: number) => {
    const account = {
      serverUrl: `https://${server}.test`,
      userId: "same-user",
      connection: {
        rid,
        lifetime: new AbortController().signal,
        subscribeDesktopReads: () => () => {},
        readDesktopUnread: async () => ({
          collapsed: true,
          mentions: 0,
          unread: false,
        }),
        prepareDesktopPost: async () => ({
          ...change,
          title: "Hi",
          siteName: server,
        }),
      },
    } as unknown as AccountEventSource;
    notifications.listener.opened(account);
    return account;
  };
  const north = open("north", 1),
    south = open("south", 2);
  const oldReader = notifications.registerReading(
    north.serverUrl,
    north.userId,
    () => true,
  );
  const reading = vi.fn(() => true);
  const currentReader = notifications.registerReading(
    south.serverUrl,
    south.userId,
    reading,
  );
  oldReader();
  try {
    for (const account of [north, south, north]) {
      notifications.listener.notice(
        account,
        { kind: "posts", changes: [change] },
        account.connection.lifetime,
      );
    }
    await vi.waitFor(() => {
      expect(reading).toHaveBeenCalledOnce();
      expect(post).toHaveBeenCalledTimes(1);
    });
    expect(post).toHaveBeenCalledWith(
      1,
      expect.objectContaining({ title: "north · Hi", postId: "post" }),
    );
  } finally {
    currentReader();
    notifications.listener.closed(south.serverUrl, south.userId, true);
    notifications.listener.closed(north.serverUrl, north.userId, false);
  }
  await vi.waitFor(() =>
    expect(clear.mock.calls).toEqual([[south.serverUrl, south.userId]]),
  );
});
