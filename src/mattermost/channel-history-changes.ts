import type { ChannelPostChange } from "./channel-post-records.ts";
import type { ReactionPublication } from "./live-post-reactions.ts";
import type { LiveHistoryAccess } from "./local-history.ts";

/** Confirmed local observations for one open account and a specific channel. */
export function createChannelHistoryChanges() {
  type Listener = (
    source?: AbortSignal,
    posts?: readonly ChannelPostChange[],
    forwardOrder?: readonly string[],
    signedReadStartedAt?: number,
    reaction?: ReactionPublication,
    access?: readonly LiveHistoryAccess[],
  ) => void;
  const channels = new Map<string, Set<Listener>>();
  const publications = new Map<string, Promise<void>>();
  let closed = false;
  return {
    async publishAfterCommit<T>(
      channelId: string,
      operation: () => Promise<T>,
    ) {
      // Start after the previous commit has delivered its notification, even if it failed.
      const committed = (publications.get(channelId) ?? Promise.resolve()).then(
        operation,
      );
      const finished = committed.then(
        () => {},
        () => {},
      );
      publications.set(channelId, finished);
      try {
        return await committed;
      } finally {
        if (publications.get(channelId) === finished)
          publications.delete(channelId);
      }
    },
    subscribe(channelId: string, listener: Listener) {
      if (closed) return () => {};
      const listeners = channels.get(channelId) ?? new Set<Listener>();
      channels.set(channelId, listeners);
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (!listeners.size && channels.get(channelId) === listeners)
          channels.delete(channelId);
      };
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
      for (const listener of channels.get(channelId) ?? [])
        listener(...observed);
    },
    notifyAccess(
      channelId: string,
      source: AbortSignal | undefined,
      access: LiveHistoryAccess,
    ) {
      for (const listener of channels.get(channelId) ?? [])
        listener(source, undefined, undefined, undefined, undefined, [access]);
    },
    notifyReaction(source: AbortSignal, reaction: ReactionPublication) {
      for (const listener of channels.get(reaction.channelId) ?? [])
        listener(source, undefined, undefined, undefined, reaction);
    },
    close() {
      closed = true;
      channels.clear();
    },
  };
}
