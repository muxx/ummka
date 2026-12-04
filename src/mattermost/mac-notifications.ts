import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { NotificationReadingAddress } from "../channels/use-account-post-observer.ts";
import type { EntryLanguage } from "../entry/language.ts";
import type {
  ChannelEventNotice,
  ChannelPostChange,
} from "./account-channel-events.ts";
import { directoryProblem } from "./account-directory-error.ts";
import type {
  AccountEventSource,
  AccountEventListener,
} from "./account-event-connections.ts";
import { type DesktopUnread, dockLabel } from "./desktop-unread.ts";

type Created = Extract<ChannelPostChange, { kind: "created" }>;
type Reading = (
  address: Omit<NotificationReadingAddress, "account">,
) => boolean;
type Changes = {
  channels: Set<string>;
  threads: boolean;
  full: boolean;
  posts: Map<string, Created>;
};
const empty = (): Changes => ({
  channels: new Set(),
  threads: false,
  full: false,
  posts: new Map(),
});
type ClearFilter = {
  channel?: string;
  post?: string;
  through?: number;
  thread?: string;
  team?: string;
  threadsOnly?: boolean;
  views?: Record<string, number>;
};
function clear(server: string, user: string, filter: ClearFilter = {}) {
  return invoke("clear_mac_notifications", {
    filter: { server, user, ...filter },
  });
}

function observeAccount(
  account: AccountEventSource,
  locale: EntryLanguage,
  publish: (value: DesktopUnread) => void,
  reading: Reading,
  authorize: () => Promise<boolean>,
) {
  const owner = new AbortController();
  const signal = AbortSignal.any([owner.signal, account.connection.lifetime]);
  const seen = new Set<string>();
  let pending = empty();
  let lastPost = -Infinity;
  let burst = 0;
  let active = false;
  async function flush() {
    active = true;
    try {
      while (
        !signal.aborted &&
        (pending.full || pending.channels.size || pending.threads)
      ) {
        const batch = pending;
        pending = empty();
        try {
          const value = await account.connection.readDesktopUnread(
            batch.full
              ? null
              : { channels: [...batch.channels], threads: batch.threads },
            signal,
          );
          signal.throwIfAborted();
          publish(value);
          if (value.views) dismiss({ views: value.views });
          for (const change of batch.posts.values()) {
            if (seen.has(change.postId) || !(await authorize())) continue;
            try {
              const content = await account.connection.prepareDesktopPost(
                change,
                locale,
                signal,
              );
              signal.throwIfAborted();
              if (!content || reading(content)) continue;
              const delivered = await invoke<boolean>("post_mac_notification", {
                rid: account.connection.rid,
                notice: {
                  ...content,
                  title: `${content.siteName || new URL(account.serverUrl).host} · ${content.title}`,
                },
              });
              if (delivered && signal.aborted) {
                dismiss({ post: change.postId });
                return;
              }
              if (delivered) {
                seen.add(change.postId);
                if (seen.size > 256) {
                  const first = seen.values().next();
                  if (!first.done) seen.delete(first.value);
                }
              }
            } catch {
              if (!signal.aborted)
                console.warn(
                  "Could not deliver a Mattermost post notification",
                );
            }
          }
        } catch (error) {
          if (!signal.aborted && typeof directoryProblem(error) === "string") {
            publish({ mentions: 0, unread: false });
            dismiss({});
          }
          if (!signal.aborted)
            console.warn("Could not synchronize the desktop unread count");
        }
      }
    } finally {
      active = false;
    }
  }
  function schedule() {
    if (!active) void flush();
  }
  function dismiss(filter: ClearFilter) {
    void clear(account.serverUrl, account.userId, filter).catch(() =>
      console.warn("Could not clear Mac notifications"),
    );
  }
  function notice(notice: ChannelEventNotice) {
    if (signal.aborted) return;
    switch (notice.kind) {
      case "posts":
        for (const change of notice.changes) {
          pending.channels.add(change.channelId);
          pending.threads ||= change.rootId !== null;
          if (change.kind === "created") {
            const now = performance.now();
            if (now - lastPost >= 100) burst = 0;
            lastPost = now;
            if (++burst <= 5) pending.posts.set(change.postId, change);
          }
          if (change.kind === "deleted") {
            pending.posts.delete(change.postId);
            dismiss({ post: change.postId });
          }
        }
        break;
      case "ownReadChange":
        if (notice.scope === "channelViews")
          for (const id of Object.keys(notice.channelTimes)) {
            pending.channels.add(id);
            dismiss({
              channel: id,
              through: notice.channelTimes[id],
              thread: "",
            });
          }
        else if (notice.scope === "channelUnread")
          pending.channels.add(notice.channelId);
        else {
          pending.threads = true;
          if (notice.scope === "thread")
            dismiss({
              channel: notice.channelId,
              thread: notice.threadId,
              through: notice.timestamp,
            });
          else if (notice.scope === "channelThreads")
            dismiss({
              channel: notice.channelId,
              threadsOnly: true,
              through: notice.timestamp,
            });
          else if (notice.timestamp !== null)
            dismiss({
              team: notice.teamId,
              threadsOnly: true,
              through: notice.timestamp,
            });
        }
        break;
      case "ownChannelMembership":
        if (notice.change === "left") dismiss({ channel: notice.channelId });
        pending.full = true;
        break;
      case "collapsePreference":
      case "reconcile":
        pending.full = true;
        break;
      default:
        return;
    }
    schedule();
  }
  const detach = account.connection.subscribeDesktopReads(
    (channels, threads, viewed) => {
      for (const id of channels) pending.channels.add(id);
      pending.threads ||= threads;
      if (viewed)
        for (const [id, time] of Object.entries(viewed))
          dismiss({ channel: id, through: time, thread: "" });
      schedule();
    },
  );
  return {
    notice,
    close: () => {
      owner.abort();
      detach();
    },
  };
}

export function macNotifications(locale: EntryLanguage) {
  const accounts = new Map<string, ReturnType<typeof observeAccount>>();
  const unread = new Map<string, DesktopUnread>();
  let focused: { server: string; user: string; reading: Reading } | undefined;
  let permission: Promise<boolean> | undefined;
  let badge: Promise<void> = Promise.resolve();
  let label: string | undefined;
  let badgesAllowed = false;
  function authorize() {
    permission ??= invoke<boolean>("authorize_mac_notifications")
      .then(async (allowed) => {
        badgesAllowed = await invoke<boolean>("mac_badges_enabled");
        update();
        return allowed;
      })
      .catch(() => false);
    return permission;
  }
  function update() {
    const next = badgesAllowed ? dockLabel(unread.values()) : undefined;
    if (label === next) return;
    label = next;
    badge = badge
      .then(async () => {
        if (label === next) await getCurrentWindow().setBadgeLabel(next);
      })
      .catch(() => {
        label = undefined;
        console.warn("Could not update the Mac Dock badge");
      });
  }
  const listener: AccountEventListener = {
    opened(account) {
      void authorize();
      const session = observeAccount(
        account,
        locale,
        (value) => {
          unread.set(account.serverUrl, value);
          update();
        },
        (address) =>
          focused?.server === account.serverUrl &&
          focused.user === account.userId &&
          focused.reading(address),
        authorize,
      );
      accounts.set(account.serverUrl, session);
      session.notice({ kind: "reconcile" });
    },
    notice(account, event) {
      accounts.get(account.serverUrl)?.notice(event);
    },
    closed(server, user, removed) {
      accounts.get(server)?.close();
      accounts.delete(server);
      unread.delete(server);
      update();
      if (removed)
        void clear(server, user).catch(() =>
          console.warn("Could not remove the signed-out account notifications"),
        );
    },
  };
  return {
    listener,
    refreshPermission() {
      permission = undefined;
      if (accounts.size) void authorize();
    },
    registerReading(server: string, user: string, reading: Reading) {
      const current = { server, user, reading };
      focused = current;
      return () => {
        if (focused === current) focused = undefined;
      };
    },
  };
}
