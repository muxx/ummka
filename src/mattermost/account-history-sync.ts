import { ResponseError } from "../../vendor/mattermost/index.js";
import type { ChannelEventNotice } from "./account-channel-events.ts";
import { accountPostReceipts } from "./channel-event-receipts.ts";
import type {
  ChannelRefreshRequest,
  HistoryPageReceipt,
} from "./channel-history-refresh.ts";
import type {
  applyPostEventHistory,
  HistoryPostAddress,
} from "./channel-post-event-history.ts";
import type { ThreadHistoryAddress } from "./thread-history-sync.ts";

type Catalog = {
  collapsed: boolean;
  channels: Map<string, string>;
  threads: Map<string, ThreadHistoryAddress>;
};
type Work = HistoryPostAddress & { revision: string };
type Store = {
  queue(changes: HistoryPostAddress[]): Promise<string>;
  pending(except: string[]): Promise<Work[]>;
  finish(row: Work): Promise<unknown>;
  forget(channelId: string): Promise<unknown>;
  retain(channels: string[]): Promise<unknown>;
};
type Owner = {
  catalog(signal: AbortSignal): Promise<Catalog>;
  following(
    address: ThreadHistoryAddress,
    signal: AbortSignal,
  ): Promise<boolean>;
  page(
    request: ChannelRefreshRequest,
    signal: AbortSignal,
  ): Promise<HistoryPageReceipt>;
  post(
    channelId: string,
    changes: HistoryPostAddress[],
    signal: AbortSignal,
  ): ReturnType<typeof applyPostEventHistory>;
  verifyPost(postId: string, signal: AbortSignal): Promise<void>;
  thread(
    address: ThreadHistoryAddress,
    refresh: boolean,
    verify?: boolean,
  ): Promise<void>;
  cancel(test: (address: ThreadHistoryAddress) => boolean): void;
};

export function accountHistorySync(
  store: Store,
  owner: Owner,
  lifetime: AbortSignal,
) {
  const receipts = accountPostReceipts();
  let registration: Promise<void> = Promise.resolve();
  let catalog: Catalog | undefined;
  let connection: AbortController | undefined;
  let running: Promise<void> | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let backoff = 1000;
  let requested = false;
  let recover = false;
  const refreshRoots = new Set<string>();
  const activeFills = new Map<string, Promise<void>>();
  function prepare(address: ThreadHistoryAddress, refresh = true) {
    const active = connection;
    const pending = owner.thread(address, refresh);
    if (activeFills.get(address.rootId) === pending) return;
    activeFills.set(address.rootId, pending);
    void pending
      .catch(() => {
        if (
          active &&
          active === connection &&
          !active.signal.aborted &&
          catalog?.threads.has(address.rootId)
        ) {
          refreshRoots.add(address.rootId);
          later();
        }
      })
      .finally(() => {
        if (activeFills.get(address.rootId) === pending)
          activeFills.delete(address.rootId);
      });
  }
  async function drain(signal: AbortSignal) {
    while (requested) {
      requested = false;
      const checking = recover;
      recover = false;
      if (!catalog || checking) {
        const state = await owner.catalog(signal);
        signal.throwIfAborted();
        if (catalog && state.collapsed) {
          for (const address of catalog.threads.values()) {
            if (
              !state.threads.has(address.rootId) &&
              state.channels.has(address.channelId) &&
              (await owner.following(address, signal))
            ) {
              state.threads.set(address.rootId, address);
            }
          }
        }
        owner.cancel(
          (a) =>
            catalog?.threads.has(a.rootId) === true &&
            !state.threads.has(a.rootId),
        );
        await store.retain([...state.channels.keys()]);
        receipts.retain(state.channels);
        signal.throwIfAborted();
        catalog = state;
      }
      const state = catalog;
      for (const id of [...refreshRoots]) {
        refreshRoots.delete(id);
        const address = state.threads.get(id);
        if (address) prepare(address);
      }
      let failure: { cause: unknown } | undefined;
      const deferredChannels = new Set<string>();
      for (;;) {
        signal.throwIfAborted();
        const pending = await store.pending([...deferredChannels]);
        if (!pending.length) break;
        const channels = new Map<string, Work[]>();
        for (const row of pending) {
          const group = channels.get(row.channelId) ?? [];
          group.push(row);
          channels.set(row.channelId, group);
        }
        for (const [channelId, rows] of channels) {
          try {
            if (state.channels.has(channelId)) {
              const written = await owner.post(channelId, rows, signal);
              signal.throwIfAborted();
              await registration;
              receipts.commit(rows, written);
              if (
                rows.some(
                  (r) =>
                    r.kind === "created" && (!state.collapsed || !r.rootId),
                )
              )
                await owner.page(
                  {
                    kind: "latest",
                    channelId,
                    collapsedThreads: state.collapsed,
                  },
                  signal,
                );
              for (const id of new Set(rows.map((r) => r.rootId ?? r.postId))) {
                const a = state.threads.get(id);
                if (
                  a &&
                  !rows.some((r) => r.postId === id && r.kind === "deleted")
                )
                  prepare(a);
              }
            } else {
              await registration;
              receipts.commit(rows, {
                result: { kind: "applied" },
                changes: [],
                refused: rows.map((r) => r.postId),
              });
            }
            signal.throwIfAborted();
            for (const row of rows) await store.finish(row);
          } catch (error) {
            signal.throwIfAborted();
            if (error instanceof ResponseError && error.response.status === 429)
              throw error;
            deferredChannels.add(channelId);
            failure ??= { cause: error };
          }
        }
      }
      if (failure) throw failure.cause;
    }
  }
  function later(error?: unknown) {
    if (retry || !connection || lifetime.aborted) return;
    let wait = backoff;
    if (error instanceof ResponseError && error.response.status === 429) {
      const value = error.response.headers.get("retry-after");
      if (value)
        wait = Math.max(
          wait,
          /^\d+$/.test(value)
            ? 1000 * Number(value)
            : Date.parse(value) - Date.now() || 0,
        );
    }
    backoff = Math.min(backoff * 2, 60000);
    retry = setTimeout(() => {
      retry = undefined;
      wake();
    }, wait);
  }
  function wake() {
    requested = true;
    if (running || !connection || retry) return;
    const signal = connection.signal;
    running = drain(signal)
      .then(
        () => {
          backoff = 1000;
        },
        (e) => {
          if (!signal.aborted) {
            recover = true;
            later(e);
          }
        },
      )
      .finally(() => {
        running = undefined;
        if (requested && connection && !retry) wake();
      });
  }
  function disconnect() {
    clearTimeout(retry);
    retry = undefined;
    receipts.cancel(
      new DOMException("Account history disconnected", "AbortError"),
    );
    connection?.abort();
    connection = undefined;
    owner.cancel(() => true);
  }
  lifetime.addEventListener("abort", disconnect, { once: true });
  return {
    online(ready: boolean) {
      if (!ready) {
        disconnect();
        return;
      }
      if (connection || lifetime.aborted) return;
      connection = new AbortController();
      recover = true;
      wake();
    },
    async notice(notice: ChannelEventNotice) {
      if (notice.kind === "posts") {
        const changes = notice.changes.map(
          ({ kind, rootId, postId, channelId }) => ({
            kind,
            rootId,
            postId,
            channelId,
          }),
        );
        const awaiting = receipts.track(notice.changes);
        const saving = store.queue(changes).then(
          (revision) => {
            for (const receipt of awaiting) receipt.revision = revision;
          },
          (error) => {
            receipts.cancel(error);
            throw error;
          },
        );
        registration = saving.catch(() => {});
        await saving;
        for (const r of changes)
          if (r.kind === "deleted" && !r.rootId)
            owner.cancel((a) => a.rootId === r.postId);
      } else if (
        notice.kind === "ownChannelMembership" ||
        notice.kind === "threadModeChanged" ||
        notice.kind === "reconcile"
      ) {
        if (
          notice.kind === "ownChannelMembership" &&
          notice.change === "left"
        ) {
          catalog?.channels.delete(notice.channelId);
          owner.cancel((a) => a.channelId === notice.channelId);
          await store.forget(notice.channelId);
        }
        const online = Boolean(connection);
        disconnect();
        recover = true;
        if (online && !lifetime.aborted) connection = new AbortController();
      } else if (notice.kind === "followedThreadsChanged") {
        if (
          notice.change === "updated" &&
          notice.address &&
          catalog?.threads.get(notice.address.threadId)?.channelId ===
            notice.address.channelId
        )
          refreshRoots.add(notice.address.threadId);
        else {
          if (notice.change === "following" && !notice.following) {
            catalog?.threads.delete(notice.threadId);
            owner.cancel((a) => a.rootId === notice.threadId);
          }
          recover = true;
        }
      } else return;
      wake();
    },
  };
}
