import type { ChannelPostChange } from "./channel-post-records.ts";
import type { ReactionPublication } from "./live-post-reactions.ts";
import type { LiveHistoryAccess } from "./local-history.ts";

type Listener = (
  source?: AbortSignal,
  posts?: readonly ChannelPostChange[],
  forwardOrder?: readonly string[],
  signedReadStartedAt?: number,
  reaction?: ReactionPublication,
  access?: readonly LiveHistoryAccess[],
) => void;
type AccountKey = string | symbol;
type Audience = { channels: Map<string, Set<Listener>>; handles: number };
const audiences = new Map<string, Audience>();
const publications = new Map<AccountKey, Promise<void>>();

/** One local commit and its publication per account. Network reads are scheduled by the caller. */
export function createChannelHistoryChanges(account?: string) {
  const key: AccountKey = account ?? Symbol();
  const audience = (account && audiences.get(account)) || {
    channels: new Map<string, Set<Listener>>(),
    handles: 0,
  };
  audience.handles++;
  if (account) audiences.set(account, audience);
  const { channels } = audience;
  const subscriptions = new Set<() => void>();
  let closed = false;
  function emit(channelId: string, args: Parameters<Listener>) {
    for (const listener of channels.get(channelId) ?? []) listener(...args);
  }
  return {
    async publishAfterCommit<T>(operation: () => Promise<T>) {
      const committed = (publications.get(key) ?? Promise.resolve()).then(
        operation,
      );
      const finished = committed.then(
        () => {},
        () => {},
      );
      publications.set(key, finished);
      try {
        return await committed;
      } finally {
        if (publications.get(key) === finished) publications.delete(key);
      }
    },
    subscribe(channelId: string, listener: Listener) {
      if (closed) return () => {};
      const listeners = channels.get(channelId) ?? new Set<Listener>();
      channels.set(channelId, listeners);
      const receive: Listener = (...args) => listener(...args);
      listeners.add(receive);
      function unsubscribe() {
        listeners.delete(receive);
        if (!listeners.size && channels.get(channelId) === listeners)
          channels.delete(channelId);
        subscriptions.delete(unsubscribe);
      }
      subscriptions.add(unsubscribe);
      return unsubscribe;
    },
    notify(
      channelId: string,
      source?: AbortSignal,
      posts?: readonly ChannelPostChange[],
      forwardOrder?: readonly string[],
      signedReadStartedAt?: number,
      access?: readonly LiveHistoryAccess[],
    ) {
      const observed: Parameters<Listener> = [source, posts, forwardOrder];
      if (signedReadStartedAt !== undefined) observed.push(signedReadStartedAt);
      if (access?.length) observed[5] = access;
      emit(channelId, observed);
    },
    notifyAccess(
      channelId: string,
      source: AbortSignal | undefined,
      access: LiveHistoryAccess,
    ) {
      emit(channelId, [
        source,
        undefined,
        undefined,
        undefined,
        undefined,
        [access],
      ]);
    },
    notifyReaction(source: AbortSignal, reaction: ReactionPublication) {
      emit(reaction.channelId, [
        source,
        undefined,
        undefined,
        undefined,
        reaction,
      ]);
    },
    close() {
      if (closed) return;
      closed = true;
      audience.handles--;
      if (account && !audience.handles) audiences.delete(account);
      for (const unsubscribe of subscriptions) unsubscribe();
    },
  };
}
