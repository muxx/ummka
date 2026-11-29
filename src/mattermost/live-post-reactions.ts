import type { Reaction } from "../../vendor/mattermost/index.js";

export type PostReactionAddress = { channelId: string; postId: string };
export type ReactionSnapshot = {
  reactions: readonly Reaction[];
  observation: string;
};
export type ReactionPublication = PostReactionAddress & ReactionSnapshot;

type Job = {
  next?: { address: PostReactionAddress; scope: AbortSignal; exact: boolean };
};

// Merge adjacent WebSocket deliveries, including groups split by their receipt.
const mergeWindowMs = 40;

export function queueLiveReactionReads(
  read: (
    address: PostReactionAddress,
    signal: AbortSignal,
    exact: boolean,
  ) => Promise<unknown>,
  lifetime: AbortSignal,
) {
  const jobs = new Map<string, Job>();

  function start(key: string, job: Job) {
    window.setTimeout(() => {
      const next = job.next;
      job.next = undefined;
      void (async () => {
        if (
          !next ||
          lifetime.aborted ||
          next.scope.aborted ||
          (!next.exact &&
            (document.visibilityState === "hidden" || !navigator.onLine))
        )
          return;
        const signal = AbortSignal.any([lifetime, next.scope]);
        await read(next.address, signal, next.exact);
      })()
        .catch(() => {
          // A failed confirmation leaves the durable marker for the next
          // event or ordinary signed history read.
        })
        .finally(() => {
          if (job.next && !lifetime.aborted) start(key, job);
          else jobs.delete(key);
        });
    }, mergeWindowMs);
  }

  return (
    addresses: readonly PostReactionAddress[],
    scope: AbortSignal,
    exact = false,
  ) => {
    if (scope.aborted || lifetime.aborted) return;
    for (const address of addresses) {
      const key = address.channelId + address.postId;
      const next = { address, scope, exact };
      const queued = jobs.get(key);
      if (queued) {
        if (exact || !queued.next?.exact) queued.next = next;
      } else {
        const job = { next };
        jobs.set(key, job);
        start(key, job);
      }
    }
  };
}
