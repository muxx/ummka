import type { ChannelPostChange } from "./channel-post-records.ts";
import type { ReactionPublication } from "./live-post-reactions.ts";
import type { LiveHistoryAccess, LocalPost } from "./local-history.ts";

type Listener = (
  source?: AbortSignal,
  posts?: readonly ChannelPostChange[],
  forwardOrder?: readonly string[],
  signedReadStartedAt?: number,
  reaction?: ReactionPublication,
  access?: readonly LiveHistoryAccess[],
) => void;
type Preview = Pick<LocalPost, "id" | "channelId" | "createAt" | "updateAt">;
export type CheckedThreadPreviews = {
  channelId: string;
  threadId: string | null;
  bodies: Record<string, LocalPost | null>;
};
type PreviewObserver = {
  current(): Iterable<Preview>;
  apply(result: CheckedThreadPreviews): void;
};
type SourceChange =
  | { kind: "roster"; teams: ReadonlySet<string> }
  | {
      kind: "created" | "deleted" | "edited";
      postId: string;
      rootId?: string | null;
    }
  | { kind: "joined" | "left" | "reconcile" };
type Subscription = {
  previews?: PreviewObserver;
  sourceChanged?: (change: SourceChange) => void;
};
type AccountKey = string | symbol;
type Audience = {
  channels: Map<string, Map<Listener, Subscription>>;
  handles: number;
  quoteSources: Map<string, symbol>;
};
const audiences = new Map<string, Audience>();
const publications = new Map<AccountKey, Promise<void>>();

/** One local commit and its publication per account. Network reads are scheduled by the caller. */
export function createChannelHistoryChanges(account?: string) {
  const key: AccountKey = account ?? Symbol();
  const audience = (account && audiences.get(account)) || {
    channels: new Map<string, Map<Listener, Subscription>>(),
    handles: 0,
    quoteSources: new Map<string, symbol>(),
  };
  audience.handles++;
  if (account) audiences.set(account, audience);
  const { channels } = audience;
  const subscriptions = new Set<() => void>();
  let closed = false;
  function emit(channelId: string, args: Parameters<Listener>) {
    for (const listener of channels.get(channelId)?.keys() ?? [])
      listener(...args);
  }
  return {
    observeQuoteSource(channelId: string) {
      const token = audience.quoteSources.get(channelId) ?? Symbol();
      audience.quoteSources.set(channelId, token);
      return () => !closed && audience.quoteSources.get(channelId) === token;
    },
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
    subscribe(
      channelId: string,
      listener: Listener,
      previews?: PreviewObserver,
      sourceChanged?: Subscription["sourceChanged"],
    ) {
      if (closed) return () => {};
      const listeners =
        channels.get(channelId) ?? new Map<Listener, Subscription>();
      channels.set(channelId, listeners);
      const receive: Listener = (...args) => listener(...args);
      listeners.set(receive, { previews, sourceChanged });
      function unsubscribe() {
        listeners.delete(receive);
        if (!listeners.size && channels.get(channelId) === listeners)
          channels.delete(channelId);
        subscriptions.delete(unsubscribe);
      }
      subscriptions.add(unsubscribe);
      return unsubscribe;
    },
    sourceChanged(channelId: string, change: SourceChange) {
      audience.quoteSources.delete(channelId);
      for (const listener of channels.get(channelId)?.values() ?? [])
        listener.sourceChanged?.(change);
    },
    reconcileSources(change: SourceChange = { kind: "reconcile" }) {
      audience.quoteSources.clear();
      for (const listeners of channels.values())
        for (const listener of listeners.values())
          listener.sourceChanged?.(change);
    },
    mountedPreviews(channelId: string) {
      const byId = new Map<string, Preview>();
      for (const { previews: observer } of channels.get(channelId)?.values() ??
        []) {
        if (!observer) continue;
        for (const {
          id,
          channelId,
          createAt,
          updateAt,
        } of observer.current()) {
          const prior = byId.get(id);
          if (!prior || prior.updateAt < updateAt)
            byId.set(id, { id, channelId, createAt, updateAt });
        }
      }
      return [...byId.values()];
    },
    publishPreviews(result: CheckedThreadPreviews) {
      for (const { previews: observer } of channels
        .get(result.channelId)
        ?.values() ?? [])
        observer?.apply(result);
    },
    notify(
      channelId: string,
      source?: AbortSignal,
      posts?: readonly ChannelPostChange[],
      forwardOrder?: readonly string[],
      signedReadStartedAt?: number,
      access?: readonly LiveHistoryAccess[],
    ) {
      audience.quoteSources.delete(channelId);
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
      audience.quoteSources.delete(channelId);
      emit(channelId, [
        source,
        undefined,
        undefined,
        undefined,
        undefined,
        [access],
      ]);
    },
    notifyReaction(
      source: AbortSignal,
      reaction: ReactionPublication,
      signedReadStartedAt?: number,
    ) {
      emit(reaction.channelId, [
        source,
        undefined,
        undefined,
        signedReadStartedAt,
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
