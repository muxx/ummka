import type {
  applyPostEventHistory,
  HistoryPostAddress,
} from "./channel-post-event-history.ts";

type Projection = Awaited<ReturnType<typeof applyPostEventHistory>> & {
  head?: { collapsed: boolean; cutoff?: number };
  channelDenied?: boolean;
};
type Receipt = {
  channelId: string;
  revision?: string;
  result: Promise<Projection>;
  resolve: (value: Projection) => void;
  reject: (error: unknown) => void;
};

// The native observer and its attached view use different account connections.
// The receipt follows the original decoded event even if the view regroups it.
const published = new WeakMap<HistoryPostAddress, Promise<Projection>>();
export function accountPostReceipts() {
  const waiting = new Map<string, Receipt>();
  function track(events: HistoryPostAddress[]) {
    return events.map((event) => {
      let receipt = waiting.get(event.postId);
      if (!receipt) {
        let resolve!: Receipt["resolve"], reject!: Receipt["reject"];
        const result = new Promise<Projection>((ok, fail) => {
          resolve = ok;
          reject = fail;
        });
        // Most events have no attached view.
        void result.catch(() => {});
        receipt = { channelId: event.channelId, result, resolve, reject };
        waiting.set(event.postId, receipt);
      }
      receipt.revision = undefined;
      published.set(event, receipt.result);
      return receipt;
    });
  }
  return {
    track,
    commit(
      rows: (HistoryPostAddress & { revision: string })[],
      result: Projection,
    ) {
      for (const row of rows) {
        const receipt = waiting.get(row.postId);
        if (!receipt || receipt.revision !== row.revision) continue;
        receipt.resolve(result);
        waiting.delete(row.postId);
      }
    },
    retain(channels: ReadonlyMap<string, string>) {
      for (const [postId, receipt] of waiting) {
        if (channels.has(receipt.channelId)) continue;
        receipt.resolve({
          result: { kind: "applied" },
          changes: [],
          refused: [postId],
          channelDenied: true,
        });
        waiting.delete(postId);
      }
    },
    cancel(error: unknown) {
      for (const receipt of waiting.values()) receipt.reject(error);
      waiting.clear();
    },
  };
}

export function readEventReceipt(
  rows: readonly HistoryPostAddress[],
  signal: AbortSignal,
  headMode?: boolean,
) {
  const results = rows.map((row) => published.get(row));
  if (!rows.length || results.includes(undefined)) return;
  return (async (): Promise<Projection> => {
    signal.throwIfAborted();
    let cancel!: () => void;
    const cancelled = new Promise<never>((_, reject) => {
      cancel = () => reject(signal.reason);
      signal.addEventListener("abort", cancel, { once: true });
    });
    try {
      const commits = await Promise.race([Promise.all(results), cancelled]);
      signal.throwIfAborted();
      const accepted = new Map(rows.map((row, i) => [row.postId, commits[i]]));
      const changes: Projection["changes"] = [];
      const refused: string[] = [],
        archived: string[] = [];
      const covered =
        headMode !== undefined &&
        commits.every((c) => c?.head?.collapsed === headMode);
      const cutoff = Math.max(0, ...commits.map((c) => c?.head?.cutoff ?? 0));
      const channelDenied = commits.some((c) => c?.channelDenied);
      for (const commit of new Set(commits)) {
        if (!commit) throw Error("Missing channel event receipt");
        changes.push(
          ...commit.changes.filter((row) => accepted.get(row.id) === commit),
        );
        refused.push(
          ...(commit.refused ?? []).filter((id) => accepted.get(id) === commit),
        );
        archived.push(
          ...(commit.archived ?? []).filter(
            (id) => accepted.get(id) === commit,
          ),
        );
      }
      return {
        result: { kind: "applied" },
        changes,
        refused,
        archived,
        ...(covered && {
          head: { collapsed: headMode, ...(cutoff && { cutoff }) },
        }),
        ...(channelDenied && { channelDenied }),
      };
    } finally {
      signal.removeEventListener("abort", cancel);
    }
  })();
}
