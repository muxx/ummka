import type { WorkspaceConnection } from "./use-workspace-read.ts";

export type ComposerGifFavoritesAccount = Pick<
  WorkspaceConnection,
  "readGifFavorites" | "addGifFavorite" | "removeGifFavorite"
>;

export type GifFavoritesSnapshot = {
  /** Favorite GIPHY IDs, most recently starred first, with pending stars applied. */
  ids: readonly string[];
  status: "loading" | "ready" | "failed";
};

type Pending = { starred: boolean };

const stores = new WeakMap<
  ComposerGifFavoritesAccount,
  ReturnType<typeof createFavorites>
>();

/** One favorites view per account, shared by every picker in this window. */
export function composerGifFavorites(account: ComposerGifFavoritesAccount) {
  const existing = stores.get(account);
  if (existing) return existing;
  const store = createFavorites(account);
  stores.set(account, store);
  return store;
}

function apply(confirmed: readonly string[], pending: Map<string, Pending>) {
  if (!pending.size) return confirmed;
  const starred: string[] = [];
  for (const [id, change] of pending)
    if (change.starred && !confirmed.includes(id)) starred.unshift(id);
  return [
    ...starred,
    ...confirmed.filter((id) => pending.get(id)?.starred !== false),
  ];
}

function createFavorites(account: ComposerGifFavoritesAccount) {
  let confirmed: readonly string[] = [];
  let status: GifFavoritesSnapshot["status"] = "loading";
  let snapshot: GifFavoritesSnapshot = { ids: confirmed, status };
  let revision = 0;
  let writes = Promise.resolve();
  // Each GIF has at most one pending change; a newer toggle replaces it.
  const pending = new Map<string, Pending>();
  const listeners = new Set<() => void>();

  function publish() {
    snapshot = { ids: apply(confirmed, pending), status };
    for (const listener of listeners) listener();
  }

  async function refresh() {
    const requested = ++revision;
    if (status === "failed") {
      status = "loading";
      publish();
    }
    try {
      // Read after this window's writes so a reopened picker shows them.
      await writes;
      if (requested !== revision) return;
      const ids = await account.readGifFavorites();
      if (requested !== revision) return;
      confirmed = ids;
      status = "ready";
    } catch {
      if (requested !== revision) return;
      // A confirmed list stays usable after a later local read failure.
      if (status !== "ready") status = "failed";
    }
    publish();
  }

  /**
   * Show the star immediately and save it. On refusal only this change is
   * removed, and the returned promise rejects with the host's error.
   */
  function toggle(id: string, starred: boolean) {
    const change: Pending = { starred };
    pending.set(id, change);
    publish();
    const write = writes.then(() =>
      starred ? account.addGifFavorite(id) : account.removeGifFavorite(id),
    );
    writes = write.catch(() => {});
    return write.then(
      () => {
        // Writes run in order, so the confirmed list follows each one, even
        // when a newer toggle of the same GIF is still pending.
        if (pending.get(id) === change) pending.delete(id);
        confirmed = starred
          ? confirmed.includes(id)
            ? confirmed
            : [id, ...confirmed]
          : confirmed.filter((known) => known !== id);
        publish();
      },
      (error: unknown) => {
        if (pending.get(id) === change) {
          pending.delete(id);
          publish();
        }
        throw error;
      },
    );
  }

  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    refresh,
    toggle,
  };
}
