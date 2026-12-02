import {
  newestCollectionItems,
  type openPostCollection,
} from "./post-collection.ts";
import {
  type openSearchResults,
  searchRowsDenied,
} from "./search-results-session.ts";

type Collection = ReturnType<typeof openPostCollection>;
type Search = ReturnType<typeof openSearchResults>;
type SearchTab = ReturnType<Search["getSnapshot"]>["selected"];
type Scope =
  | { kind: "search"; model: Search; tab: SearchTab }
  | { kind: "saved" | "pins"; model: Collection };

type Origin = {
  rid: number;
  teamId: string;
  channelId: string;
  scroll: number;
};
type Target = { kind: "post" | "file"; id: string };
type Open = (target: Target, signal: AbortSignal) => Promise<boolean>;

type Position = {
  rowId: string;
  number: number;
  count: number;
  partial: boolean;
  pending: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
};

function available(scope: Scope) {
  if (scope.kind === "search") {
    const snapshot = scope.model.getSnapshot();
    const tab = snapshot[scope.tab];
    if (
      snapshot.selected !== scope.tab ||
      tab.status === "idle" ||
      searchRowsDenied(tab.error)
    )
      return null;
    const ids =
      scope.tab === "files"
        ? snapshot.files.items
            .filter((file) => file.postId)
            .map((file) => file.id)
        : snapshot.posts.items.map((post) => post.id);
    return { ids, partial: !tab.isEnd };
  }
  const state = scope.model.getSnapshot();
  if (!state.value) return null;
  return {
    ids: newestCollectionItems(state.value.items).map((row) => row.id),
    partial:
      scope.kind === "saved" &&
      (state.continuation !== "none" || (state.newer ?? "none") !== "none"),
  };
}

/** The account owns this traversal and cancels it before handing the UI to another account. */
export function openResultTraversal<Source extends Scope>(
  source: Source,
  origin: Origin,
  owner: AbortSignal,
) {
  const listeners = new Set<() => void>();
  let closed = false;
  let rows = available(source);
  let current: string | null = null;
  let pending: { id: string; controller: AbortController } | null = null;
  let position: Position | null = null;
  const unsubscribe = source.model.subscribe(changed);
  owner.addEventListener("abort", close, { once: true });
  if (owner.aborted) close();

  function publish() {
    const index = current && rows ? rows.ids.indexOf(current) : -1;
    position =
      current && rows && index >= 0
        ? {
            rowId: current,
            number: index + 1,
            count: rows.ids.length,
            partial: rows.partial,
            pending: pending !== null,
            canGoBack: index > 0,
            canGoForward: index + 1 < rows.ids.length,
          }
        : null;
    for (const notify of listeners) notify();
  }

  function close() {
    if (closed) return;
    closed = true;
    unsubscribe();
    owner.removeEventListener("abort", close);
    pending?.controller.abort();
    pending = null;
    rows = null;
    current = null;
    publish();
    listeners.clear();
  }

  function changed() {
    rows = available(source);
    if (!rows || (current && !rows.ids.includes(current))) {
      close();
      return;
    }
    if (pending && !rows.ids.includes(pending.id)) {
      pending.controller.abort();
      pending = null;
    }
    publish();
  }

  async function activate(id: string, open: Open) {
    if (closed || pending || !rows?.ids.includes(id)) return false;
    const controller = new AbortController();
    pending = { id, controller };
    publish();
    try {
      if (controller.signal.aborted) return false;
      const kind =
        source.kind === "search" && source.tab === "files" ? "file" : "post";
      const ready = await open({ kind, id }, controller.signal);
      if (!ready || controller.signal.aborted || !rows?.ids.includes(id))
        return false;
      current = id;
      return true;
    } catch (error) {
      if (controller.signal.aborted) return false;
      throw error;
    } finally {
      if (pending?.controller === controller) {
        pending = null;
        publish();
      }
    }
  }

  return {
    getSnapshot: () => position,
    subscribe(notify: () => void) {
      if (!closed) listeners.add(notify);
      return () => {
        listeners.delete(notify);
      };
    },
    open: activate,
    async step(direction: -1 | 1, open: Open) {
      if (!position || !rows) return false;
      const id = rows.ids[position.number - 1 + direction];
      return id !== undefined && activate(id, open);
    },
    cancelPending() {
      pending?.controller.abort();
    },
    /** Release the iterator, keeping its live source for the returning pane. */
    async takeOrigin(
      rid: number,
      mayRestore: (
        teamId: string,
        channelId: string,
        signal: AbortSignal,
      ) => Promise<boolean>,
    ) {
      if (rid !== origin.rid || !position || closed || pending) return null;
      const id = position.rowId;
      const controller = new AbortController();
      pending = { id, controller };
      publish();
      try {
        if (controller.signal.aborted) return null;
        const allowed = await mayRestore(
          origin.teamId,
          origin.channelId,
          controller.signal,
        );
        if (controller.signal.aborted) return null;
        close();
        return allowed ? { ...origin, rowId: id, source } : null;
      } catch (error) {
        if (controller.signal.aborted) return null;
        throw error;
      } finally {
        if (pending?.controller === controller) {
          pending = null;
          publish();
        }
      }
    },
    close,
  };
}
