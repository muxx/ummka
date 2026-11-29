import type { WorkspaceConnection } from "./use-workspace-read.ts";

export type EmojiCatalogAccount = Pick<
  WorkspaceConnection,
  "readCustomEmojiPage" | "searchCustomEmoji"
>;
type Catalog = Awaited<ReturnType<EmojiCatalogAccount["readCustomEmojiPage"]>>;
type EmojiEntry = { kind: "custom"; id: string; name: string };
type Results = {
  entries: readonly EmojiEntry[];
  phase: "idle" | "loading" | "ready" | "failed" | "disabled";
};
type Browse = Results & { nextPage: number | null };
type Search = Results & { term: string };

const pageSize = 48;
const empty: Results = { entries: [], phase: "idle" };

function merge(before: readonly EmojiEntry[], answer: Catalog): Results {
  if (answer.kind === "disabled") return { ...empty, phase: "disabled" };
  const entries = new Map(before.map((entry) => [entry.id, entry]));
  for (const { id, name } of answer.emoji)
    entries.set(id, { kind: "custom", id, name });
  return { phase: "ready", entries: [...entries.values()] };
}

// One signed connection owns the two independent reads until the picker closes.
export function openEmojiPaletteResults(account: EmojiCatalogAccount) {
  type Snapshot = { browse: Browse; search: Search };
  const listeners = new Set<() => void>();
  let state: Snapshot = {
    browse: { ...empty, nextPage: 0 },
    search: { ...empty, term: "" },
  };
  let browseRequest: AbortController | undefined;
  let searchRequest: AbortController | undefined;
  let closed = false;

  function publish(next: Partial<Snapshot>) {
    state = { ...state, ...next };
    for (const listener of listeners) listener();
  }

  async function readNext({ retry = false } = {}) {
    const page = state.browse.nextPage;
    if (
      closed ||
      browseRequest ||
      page === null ||
      (state.browse.phase === "failed") !== retry
    )
      return;

    const request = new AbortController();
    browseRequest = request;
    const { signal } = request;
    publish({ browse: { ...state.browse, phase: "loading" } });
    try {
      const answer = await account.readCustomEmojiPage(
        { page, perPage: pageSize },
        signal,
      );
      if (signal.aborted) return;
      browseRequest = undefined;
      publish({
        browse: {
          ...merge(state.browse.entries, answer),
          nextPage:
            answer.kind === "ready" && answer.emoji.length === pageSize
              ? page + 1
              : null,
        },
      });
    } catch {
      if (signal.aborted) return;
      browseRequest = undefined;
      publish({ browse: { ...state.browse, phase: "failed" } });
    }
  }

  function cancelSearch() {
    searchRequest?.abort();
    searchRequest = undefined;
  }

  async function search(term: string) {
    if (closed) return;
    cancelSearch();
    const request = new AbortController();
    searchRequest = request;
    const { signal } = request;
    publish({ search: { ...empty, term, phase: "loading" } });
    try {
      const answer = await account.searchCustomEmoji(term, signal);
      if (signal.aborted) return;
      searchRequest = undefined;
      publish({ search: { ...merge([], answer), term } });
    } catch {
      if (signal.aborted) return;
      searchRequest = undefined;
      publish({ search: { ...empty, term, phase: "failed" } });
    }
  }

  return {
    account,
    getSnapshot: () => state,
    subscribe(listener: () => void) {
      if (!closed) listeners.add(listener);
      return () => listeners.delete(listener);
    },
    readNext,
    search,
    cancelSearch,
    clearSearch() {
      cancelSearch();
      if (state.search.term) publish({ search: { ...empty, term: "" } });
    },
    close() {
      closed = true;
      browseRequest?.abort();
      browseRequest = undefined;
      cancelSearch();
      listeners.clear();
      state = {
        browse: { ...empty, nextPage: null },
        search: { ...empty, term: "" },
      };
    },
  };
}
