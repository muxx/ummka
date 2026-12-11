// @vitest-environment jsdom
import { expect, test, vi } from "vitest";
import type { AccountEventSource } from "./account-event-connections.ts";
import {
  type DesktopNotificationPlatform,
  desktopNotifications,
} from "./desktop-notifications.ts";

import { linuxNotificationCenter } from "./linux-notifications.ts";

const platform: DesktopNotificationPlatform = {
  ...linuxNotificationCenter,
  authorize: async () => true,
  badgesEnabled: async () => false,
  setBadgeLabel: async () => {},
  hasOtherLogin: async () => true,
  canPlayAudio: async () => false,
  deliveredPosts: async () => [],
  currentAccountId: async () => null,
  deliveredRecipients: async () => [],
  post: async () => true,
  clear: async () => {},
};

const change = {
  kind: "created",
  channelId: "channel",
  postId: "post",
  rootId: null,
  audience: { mentioned: true, following: false },
  notification: {},
} as const;

function openAccount(
  notifications: ReturnType<typeof desktopNotifications>,
  server: string,
  rid: number,
  connection?: Partial<AccountEventSource["connection"]>,
) {
  const account = {
    serverUrl: server,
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
      prepareDesktopPost: async ({
        postId,
        channelId,
      }: {
        postId: string;
        channelId: string;
      }) => ({
        ...change,
        postId,
        channelId,
        title: "Hi",
        siteName: "Shared company",
      }),
      ...connection,
    },
  } as unknown as AccountEventSource;
  notifications.listener.opened(account);
  return account;
}

test("archive notices refresh the Dock from the signed membership snapshot", async () => {
  let archived = false;
  const setBadgeLabel = vi.fn<DesktopNotificationPlatform["setBadgeLabel"]>(
    async () => {},
  );
  const readDesktopUnread: AccountEventSource["connection"]["readDesktopUnread"] =
    async (changes) => {
      const unread = !archived || changes !== null;
      return { collapsed: true, mentions: unread ? 1 : 0, unread, views: {} };
    };
  const notifications = desktopNotifications("en", {
    ...platform,
    badgesEnabled: async () => true,
    setBadgeLabel,
  });
  const account = openAccount(notifications, "https://north.test", 1, {
    readDesktopUnread,
  });
  try {
    await vi.waitFor(() => expect(setBadgeLabel).toHaveBeenLastCalledWith("1"));
    archived = true;
    notifications.listener.notice(
      account,
      { kind: "channelStateChanged", channelId: "channel", archived },
      account.connection.lifetime,
    );
    await vi.waitFor(() =>
      expect(setBadgeLabel).toHaveBeenLastCalledWith(undefined),
    );
  } finally {
    notifications.listener.closed(account.serverUrl, account.userId, false);
  }
});

test("switching readers and signing out only affects that recipient's notifications", async () => {
  const post = vi
    .fn<DesktopNotificationPlatform["post"]>()
    .mockResolvedValue(true);
  const clear = vi
    .fn<DesktopNotificationPlatform["clear"]>()
    .mockResolvedValue();
  const notifications = desktopNotifications("en", {
    ...platform,
    // The daemon is missing at startup, then recovers while the window stays minimized.
    authorize: vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true),
    post,
    clear,
  });
  const north = openAccount(notifications, "https://chat.test/team", 1),
    south = openAccount(notifications, "http://chat.test/team", 2);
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
      expect.objectContaining({ title: "chat.test/team · Hi", postId: "post" }),
    );
    currentReader();
    for (const account of [north, south]) {
      notifications.listener.notice(
        account,
        { kind: "posts", changes: [{ ...change, postId: "another" }] },
        account.connection.lifetime,
      );
    }
    await vi.waitFor(() => {
      for (const [rid, address] of [
        [1, "chat.test/team"],
        [2, "http://chat.test/team"],
      ] as const)
        expect(post).toHaveBeenCalledWith(
          rid,
          expect.objectContaining({
            title: `${address} · Hi`,
            postId: "another",
          }),
        );
    });
  } finally {
    currentReader();
    notifications.listener.closed(south.serverUrl, south.userId, true);
    notifications.listener.closed(north.serverUrl, north.userId, false);
  }
  await vi.waitFor(() =>
    expect(clear.mock.calls).toEqual([[south.serverUrl, south.userId]]),
  );
});

test("startup clears cards of missing and replaced logins but keeps the active recipient", async () => {
  const clear = vi
    .fn<DesktopNotificationPlatform["clear"]>()
    .mockResolvedValue();
  const active = "https://active.test",
    replaced = "https://replaced.test",
    missing = "https://missing.test";
  const notifications = desktopNotifications("en", {
    ...platform,
    clear,
    deliveredRecipients: async () =>
      [active, replaced, missing].map((server) => ({
        server,
        user: "old-user",
      })),
    currentAccountId: async (server) =>
      server === active ? "old-user" : server === replaced ? "new-user" : null,
  });
  await notifications.reconcileRecipients(new AbortController().signal);
  expect(clear.mock.calls.sort()).toEqual([
    [missing, "old-user"],
    [replaced, "old-user"],
  ]);
});

test("sign-out retries before the same login posts again while another recipient can deliver", async () => {
  const events: string[] = [];
  let unreachable = true;
  const clear = vi.fn(async () => {
    if (unreachable) throw new Error("notification_service_unavailable");
    events.push("withdrawn");
  });
  const notifications = desktopNotifications("en", {
    ...platform,
    clear,
    post: async (rid) => {
      events.push("posted " + rid);
      return true;
    },
  });
  const owner = new AbortController();
  try {
    await notifications.reconcileRecipients(owner.signal);
    const old = openAccount(notifications, "https://north.test", 1);
    notifications.listener.closed(old.serverUrl, old.userId, true);
    await vi.waitFor(() => expect(clear).toHaveBeenCalledOnce());
    const next = openAccount(notifications, old.serverUrl, 2);
    const other = openAccount(notifications, "https://south.test", 3);
    for (const account of [next, other]) {
      notifications.listener.notice(
        account,
        { kind: "posts", changes: [change] },
        account.connection.lifetime,
      );
    }
    await vi.waitFor(() => expect(events).toEqual(["posted 3"]));
    unreachable = false;
    await vi.waitFor(
      () => expect(events).toEqual(["posted 3", "withdrawn", "posted 2"]),
      { timeout: 3500 },
    );
    notifications.listener.closed(next.serverUrl, next.userId, false);
    notifications.listener.closed(other.serverUrl, other.userId, false);
  } finally {
    owner.abort();
  }
});

test("a read retries its original cutoff while the same account receives another channel's mention", async () => {
  let unavailable = true;
  const cards = new Set([100, 201]);
  const clear = vi.fn<DesktopNotificationPlatform["clear"]>(
    async (_server, _user, filter) => {
      if (unavailable) throw new Error("notification_service_unavailable");
      const through = filter?.through;
      if (through !== undefined)
        for (const created of cards)
          if (created <= through) cards.delete(created);
    },
  );
  const post = vi
    .fn<DesktopNotificationPlatform["post"]>()
    .mockResolvedValue(true);
  const notifications = desktopNotifications("en", {
    ...platform,
    clear,
    post,
  });
  const account = openAccount(notifications, "https://north.test", 1);
  try {
    notifications.listener.notice(
      account,
      {
        kind: "ownReadChange",
        scope: "channelViews",
        channelTimes: { channel: 200 },
      },
      account.connection.lifetime,
    );
    const cutoff = { channel: "channel", through: 200, thread: "" };
    await vi.waitFor(() =>
      expect(clear).toHaveBeenCalledWith(
        account.serverUrl,
        account.userId,
        cutoff,
      ),
    );
    notifications.listener.notice(
      account,
      {
        kind: "posts",
        changes: [
          { ...change, postId: "new-mention", channelId: "other-channel" },
        ],
      },
      account.connection.lifetime,
    );
    await vi.waitFor(() =>
      expect(post).toHaveBeenCalledWith(
        1,
        expect.objectContaining({
          postId: "new-mention",
          channelId: "other-channel",
        }),
      ),
    );
    expect([...cards]).toEqual([100, 201]);
    unavailable = false;
    await vi.waitFor(() => expect([...cards]).toEqual([201]), {
      timeout: 3500,
    });
    const attempts = clear.mock.calls.filter(
      ([, , filter]) => filter?.channel === "channel",
    );
    expect(attempts.map(([, , filter]) => filter)).toEqual([
      cutoff,
      {
        ...cutoff,
        deliveredThrough: {
          run: post.mock.calls[0][1].delivery.run,
          sequence: 0,
        },
      },
    ]);
  } finally {
    notifications.listener.closed(account.serverUrl, account.userId, false);
  }
});

test("a failed post deletion allows other channels to deliver before the cleanup retries", async () => {
  let unavailable = true;
  const clear = vi.fn<DesktopNotificationPlatform["clear"]>(
    async (_server, _user, filter) => {
      if (filter?.post === "removed" && unavailable)
        throw new Error("notification_service_unavailable");
    },
  );
  const post = vi
    .fn<DesktopNotificationPlatform["post"]>()
    .mockResolvedValue(true);
  const notifications = desktopNotifications("en", {
    ...platform,
    clear,
    post,
  });
  const account = openAccount(notifications, "https://north.test", 1);
  try {
    notifications.listener.notice(
      account,
      {
        kind: "posts",
        changes: [
          {
            kind: "deleted",
            channelId: "old-channel",
            postId: "removed",
            rootId: null,
          },
        ],
      },
      account.connection.lifetime,
    );
    await vi.waitFor(() =>
      expect(clear).toHaveBeenCalledWith(account.serverUrl, account.userId, {
        post: "removed",
      }),
    );
    notifications.listener.notice(
      account,
      {
        kind: "posts",
        changes: [{ ...change, postId: "fresh", channelId: "other" }],
      },
      account.connection.lifetime,
    );
    await vi.waitFor(() => expect(post).toHaveBeenCalledOnce());
    unavailable = false;
    const delivery = post.mock.calls[0][1].delivery;
    await vi.waitFor(
      () =>
        expect(clear).toHaveBeenCalledWith(account.serverUrl, account.userId, {
          post: "removed",
          deliveredThrough: {
            run: delivery.run,
            sequence: delivery.sequence - 1,
          },
        }),
      { timeout: 3500 },
    );
  } finally {
    notifications.listener.closed(account.serverUrl, account.userId, false);
  }
});
