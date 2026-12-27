import {
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  type ListPage,
  nearbyPages,
  type PageReading,
  pageRows,
  type RowPlace,
  rememberList,
  withinPlace,
} from "./channel-list-reading.ts";
import {
  type ListRequest,
  mergeListPages,
  type RefreshPosition,
  readListPages,
} from "./channel-list-request.ts";
import { workspaceFailure } from "./workspace-data.ts";

type Status = "loading" | "ready" | "failed" | "denied";
type State<Row> = {
  status: Status;
  pages: readonly ListPage<Row>[];
  request: ListRequest;
  recoveredPrevious?: boolean;
};

function initial<Row>(previous?: PageReading<Row>): State<Row> {
  return {
    status: "loading",
    pages: previous?.pages ?? [],
    request: previous
      ? { kind: "refresh", pages: previous.pages.map(({ page }) => page) }
      : { kind: "first", pages: [0] },
  };
}

export function useChannelListPages<Row>({
  history,
  channelId,
  query = "",
  online,
  keepRowsOffline = false,
  refreshRequiresPage = false,
  owner,
  load,
  id,
  sessionIssue,
}: {
  history?: Map<string, PageReading<Row>>;
  channelId: string;
  query?: string;
  online: boolean;
  keepRowsOffline?: boolean;
  refreshRequiresPage?: boolean;
  owner?: object;
  load: (page: number, signal: AbortSignal) => Promise<ListPage<Row>>;
  id: (row: Row) => string;
  sessionIssue: (reason: "session" | "unauthorized") => void;
}) {
  const [start, setStart] = useState(() =>
    online || keepRowsOffline ? history?.get(channelId) : undefined,
  );
  const [state, setState] = useState(() => initial(start));
  const terminalRead = useRef<ListRequest | null>(null);
  const [scope, setScope] = useState({
    online,
    query,
    history,
    channelId,
    owner,
  });
  if (
    scope.online !== online ||
    scope.query !== query ||
    scope.history !== history ||
    scope.channelId !== channelId ||
    scope.owner !== owner
  ) {
    setScope({ online, query, history, channelId, owner });
    if (
      state.status !== "denied" ||
      scope.online !== online ||
      scope.history !== history ||
      scope.channelId !== channelId ||
      scope.owner !== owner
    ) {
      const sameScope =
        scope.query === query &&
        scope.history === history &&
        scope.channelId === channelId &&
        scope.owner === owner;
      if (keepRowsOffline && sameScope && state.pages.length) {
        const pages = state.pages;
        setState({
          status: online ? "loading" : "ready",
          pages,
          request: { kind: "refresh", pages: pages.map(({ page }) => page) },
        });
      } else {
        const saved =
          (online || keepRowsOffline) &&
          scope.query === query &&
          scope.owner === owner
            ? history?.get(channelId)
            : undefined;
        setStart(saved);
        setState(initial(saved));
      }
    }
  }
  const read = useEffectEvent(load);
  const report = useEffectEvent(sessionIssue);
  const request = state.status === "denied" ? null : state.request;
  useLayoutEffect(() => {
    if (!online || !request) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function run(attempt: ListRequest) {
      try {
        const result = await readListPages(
          attempt,
          (page, signal) => read(page, signal),
          id,
          signal,
        );
        signal.throwIfAborted();
        const { end, recoveredPrevious } = result;
        if (end !== null) {
          terminalRead.current = attempt;
          const saved = history?.get(channelId);
          if (saved?.pages.some(({ page }) => page >= end))
            history?.delete(channelId);
        }
        setState((old) => {
          if (old.request !== attempt) return old;
          const pages = mergeListPages(old.pages, attempt.kind, result);
          // An empty deep window cannot establish that the section is empty.
          if (
            end !== null &&
            pages[0].page > 0 &&
            pages.every(({ rows }) => rows.length === 0)
          ) {
            // Discard the disproved rows, but keep the same manual refresh
            // and its focus owner until the first page settles.
            if (attempt.kind === "refresh" && attempt.retry)
              return {
                status: "loading",
                pages: [],
                request: { ...attempt, pages: [0], restarted: true },
              };
            return initial();
          }
          return { ...old, status: "ready", pages, recoveredPrevious };
        });
      } catch (cause) {
        if (signal.aborted) return;
        const failure = workspaceFailure(cause, "network");
        const terminal =
          failure === "forbidden" ||
          failure === "unauthorized" ||
          failure === "session";
        if (terminal) {
          terminalRead.current = attempt;
          history?.delete(channelId);
        }
        if (failure === "unauthorized" || failure === "session")
          report(failure);
        setState((old) =>
          old.request !== attempt
            ? old
            : {
                ...old,
                status: terminal ? "denied" : "failed",
                pages: terminal ? [] : old.pages,
              },
        );
      }
    }
    const timer =
      query && request.kind === "first" && !request.retry
        ? window.setTimeout(() => void run(request), 100)
        : undefined;
    if (timer === undefined) void run(request);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [request, online, history, channelId, query, id]);

  const rows = useMemo(() => pageRows(state.pages, id), [state.pages, id]);
  const first = state.pages[0]?.page ?? 0;
  const before = first > 0 ? first - 1 : null;
  const next = state.pages.at(-1)?.next ?? null;
  function more(page: number) {
    setState((old) =>
      old.status === "ready"
        ? {
            ...old,
            status: "loading",
            request: { kind: "edge", pages: [page] },
          }
        : old,
    );
  }
  function refresh(position?: RefreshPosition) {
    setState((old) => {
      // A failed manual retry still owns the open dialog. A second write
      // replaces the read while keeping its pages and focus owner.
      if (
        (old.status === "loading" || old.status === "failed") &&
        old.request.kind === "refresh" &&
        old.request.retry
      )
        return {
          ...old,
          status: "loading",
          request: { ...old.request, ...position },
        };
      return {
        ...old,
        status: "loading",
        request: {
          kind: refreshRequiresPage && !old.pages.length ? "first" : "refresh",
          pages: old.pages.length ? old.pages.map(({ page }) => page) : [0],
          ...position,
        },
      };
    });
  }
  function retry() {
    setState((old) =>
      old.status === "failed"
        ? {
            ...old,
            status: "loading",
            request: { ...old.request, retry: true },
          }
        : old,
    );
  }
  function remember(place: RowPlace) {
    if (
      !history ||
      !online ||
      !state.pages.length ||
      (state.status === "loading" && terminalRead.current === state.request)
    )
      return;
    const pages = nearbyPages(state.pages, place, id);
    rememberList(history, channelId, {
      pages,
      place: withinPlace(place, pageRows(pages, id).map(id)),
      query,
    });
  }

  return {
    state,
    id,
    rows,
    before,
    next,
    more,
    retry,
    refresh,
    remember,
    start: start?.place,
    acrossBefore: request?.kind === "edge" && request.pages[0] < first,
    readingMore: request?.kind === "edge",
    rechecking: request?.kind === "refresh",
  };
}
