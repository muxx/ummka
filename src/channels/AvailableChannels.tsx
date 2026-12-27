import {
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { guardButtonActivation } from "../controls/button-activation.ts";
import { availableDirectoryCopy } from "./available-directory-copy.ts";
import {
  type DirectoryChannel,
  DirectoryJoinDialog,
} from "./DirectoryJoinDialog.tsx";
import {
  DirectoryPosition,
  type DirectoryVisit,
  directoryFocusFallback,
  firstNewDirectoryRow,
  useDirectoryStart,
} from "./DirectoryPosition.tsx";
import {
  DirectoryChannelRow,
  DirectorySearch,
  directoryCopy,
  useDirectoryProgress,
} from "./DirectorySurface.tsx";
import { ListLoading } from "./ListLoading.tsx";
import {
  availableDirectoryChannels,
  openChannelDirectoryList,
} from "./open-channel-directory.ts";
import { openDirectorySearch } from "./open-directory-search.ts";
import { PageEdge } from "./PageEdge.tsx";
import { PanelRetry, PanelState } from "./PanelState.tsx";
import type { DirectoryProps } from "./TeamChannelDirectory.tsx";
import { workspaceCopy } from "./workspace-copy.ts";

const empty = () => null;
const noSubscription = () => () => {};
type Model = {
  list: ReturnType<typeof openChannelDirectoryList>;
  search: ReturnType<typeof openDirectorySearch>;
};

export function AvailableChannels({
  account,
  teamId,
  language,
  state,
  online,
  choose,
  refresh,
  sessionIssue,
  onProgress,
  selectedTab,
  visible,
  initial,
  scroll,
  createAction,
}: DirectoryProps & {
  selectedTab: boolean;
  visible: boolean;
  initial?: DirectoryVisit;
  scroll: RefObject<HTMLDivElement | null>;
  createAction?: ReactNode;
}) {
  const active = visible && selectedTab;
  const text = availableDirectoryCopy[language],
    common = workspaceCopy[language];
  const [accessLost, setAccessLost] = useState(false);
  const [model, setModel] = useState<Model | null>(null),
    [input, setInput] = useState(initial?.filter ?? "");
  const [selected, setSelected] = useState<DirectoryChannel | null>(null);
  const region = useRef<HTMLElement>(null),
    filter = useRef<HTMLInputElement>(null),
    edge = useRef<HTMLButtonElement>(null),
    opener = useRef<HTMLButtonElement | null>(null),
    statusHeading = useRef<HTMLHeadingElement>(null);
  const refreshOnReturn = useRef<"visit" | { query: string } | null>(null);
  const retryRows = useRef<readonly { id: string }[] | null>(null);
  useEffect(() => {
    const next = {
      list: openChannelDirectoryList(account, teamId, "public"),
      search: openDirectorySearch(account, teamId),
    };
    setModel(next);
    return () => {
      next.search.close();
      next.list.close();
    };
  }, [account, teamId]);
  const page = useSyncExternalStore(
    model?.list.subscribe ?? noSubscription,
    model?.list.getSnapshot ?? empty,
  );
  const search = useSyncExternalStore(
    model?.search.subscribe ?? noSubscription,
    model?.search.getSnapshot ?? empty,
  );
  const joined = useMemo(
    () => new Set(state.value?.data.channels.map((c) => c.id)),
    [state.value],
  );
  const rows = useMemo(
    () =>
      availableDirectoryChannels(
        (search?.query ? search.items : page?.items) ?? [],
        joined,
      ),
    [search?.query, search?.items, page?.items, joined],
  );
  const status = (search?.query ? search.status : page?.status) ?? "idle";
  const query = search?.query ?? "";
  const denied =
    accessLost ||
    [page?.status, search?.status].some(
      (s) => s === "forbidden" || s === "unauthorized" || s === "session",
    );
  useEffect(() => {
    for (const s of [page?.status, search?.status]) {
      if (s === "session" || s === "unauthorized") {
        sessionIssue(s);
        break;
      }
    }
    if (denied) {
      setAccessLost(true);
      setInput("");
      setSelected(null);
      opener.current = null;
      model?.search.close();
      model?.list.close();
    }
  }, [page?.status, search?.status, sessionIssue, denied, model]);
  // A manual retry keeps its inline control and reason until the request settles.
  // An automatic refresh keeps any prior failure until the replacement commits.
  // A pointer click can focus a button too. Only keyboard activation
  // should take the reader to a new row outside the current viewport.
  const [keyboardRetry, setKeyboardRetry] = useState<"refresh" | "page" | null>(
    null,
  );
  const [retryReason, setRetryReason] = useState<"storage" | "network" | null>(
    null,
  );
  const membershipKnown = Boolean(state.value);
  useLayoutEffect(() => {
    if (!model) return;
    if (!visible) refreshOnReturn.current = "visit";
    if (!active || !online || !membershipKnown || denied) {
      // pause() keeps the confirmed rows and restores prior failures.
      // Remember only the interrupted refresh, never a continuation or join.
      if (
        active &&
        !denied &&
        !retryReason &&
        (query
          ? model.search.getSnapshot().status === "refreshing"
          : model.list.getSnapshot().refreshing)
      )
        refreshOnReturn.current = { query };
      model.list.pause();
      model.search.pause();
      if (!active) {
        setSelected(null);
        opener.current = null;
        retryRows.current = null;
      }
      if (!selectedTab) {
        setInput("");
        model.search.setQuery("");
      }
      return;
    }
    const resume = refreshOnReturn.current;
    const reenter = resume === "visit" || resume?.query === query;
    refreshOnReturn.current = null;
    if (query) {
      model.list.pause();
      if (reenter || model.search.getSnapshot().status === "idle")
        void model.search.resume();
    } else {
      const page = model.list.getSnapshot();
      if (reenter && page.hasResponse) void model.list.refresh();
      else if (page.status === "idle") void model.list.more();
      else if (reenter) void model.list.retry();
    }
  }, [
    active,
    denied,
    membershipKnown,
    model,
    online,
    query,
    retryReason,
    selectedTab,
    visible,
  ]);
  const browsing =
    active && online && !!state.value && !denied && !search?.query;
  useEffect(() => {
    const button = edge.current;
    if (
      !browsing ||
      !button ||
      !model ||
      page?.status !== "ready" ||
      page.refreshing ||
      page.refreshFailure ||
      !page.hasMore
    )
      return;
    let observing = true;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (observing && entry?.isIntersecting) void model.list.more();
      },
      { root: region.current?.parentElement, rootMargin: "0px 0px 100px" },
    );
    observer.observe(button);
    return () => {
      observing = false;
      observer.disconnect();
    };
  }, [browsing, model, page]);
  useLayoutEffect(() => {
    const before = retryRows.current;
    if (!before || !active || status === "loading" || denied) return;
    retryRows.current = null;
    if (
      document.activeElement !== document.body &&
      document.activeElement !== region.current
    )
      return;
    const target =
      region.current && firstNewDirectoryRow(region.current, before, rows);
    (
      target ||
      edge.current ||
      (scroll.current && directoryFocusFallback(scroll.current))
    )?.focus({ preventScroll: true });
  }, [active, denied, status, rows, scroll]);
  function close() {
    setSelected(null);
    queueMicrotask(() => {
      const target = opener.current?.isConnected
        ? opener.current
        : filter.current;
      target?.focus({ preventScroll: true });
    });
  }
  const searching = Boolean(search?.query);
  const hasResponse = Boolean(
    searching ? search?.hasResponse : page?.hasResponse,
  );
  const failed = status === "network" || status === "storage";
  const refreshing = searching ? status === "refreshing" : !!page?.refreshing;
  useDirectoryProgress(
    onProgress,
    "available",
    active,
    online && membershipKnown && !denied && hasResponse && refreshing,
  );
  const firstRead = state.value
    ? !denied &&
      online &&
      !hasResponse &&
      (status === "loading" || status === "idle")
    : !["offline", "network", "storage"].includes(state.status);
  const refreshFailure = searching
    ? hasResponse && failed
      ? status
      : null
    : page?.refreshFailure;
  const refreshDisabled = refreshing || status === "loading";
  useLayoutEffect(() => {
    if (!active || !refreshing) setRetryReason(null);
  }, [active, refreshing]);
  const refreshIssue = refreshFailure ?? (refreshing ? retryReason : null);
  const retryingPage = !searching && !!page?.retryingPage;
  const pageRetry = failed || retryingPage;
  const tail = !!page?.hasMore && !searching;
  function retryFirstRead() {
    // Park focus while the retry button is replaced. Otherwise DirectoryPosition
    // restores it to the first visible row before the new rows arrive.
    if (document.activeElement === edge.current)
      region.current?.focus({ preventScroll: true });
    retryRows.current = rows;
    void (searching ? model?.search.retry() : model?.list.retry());
  }
  const content = active && (
    <section
      ref={region}
      tabIndex={-1}
      className="channel-directory panel-column"
      data-loading={firstRead || undefined}
      aria-label={text.available}
    >
      {state.value && (
        <DirectorySearch
          ref={filter}
          language={language}
          value={denied ? "" : input}
          onChange={(event) => {
            const value = event.target.value;
            setInput(value);
            model?.search.setQuery(value.trim().replace(/^[@#]/, ""));
          }}
          disabled={denied || !online || !model}
        />
      )}
      {createAction}
      {firstRead ? (
        <ListLoading
          key={searching ? "search" : "list"}
          message={searching ? text.search : common.loading}
        />
      ) : !state.value ? (
        state.status === "offline" ? (
          <PanelState
            variant="offline"
            role="status"
            title={common.offlineEmpty}
            message={common.noCache}
          />
        ) : (
          <PanelState
            variant="error"
            role="alert"
            message={
              state.status === "storage" ? common.storage : common.network
            }
          />
        )
      ) : denied ? (
        <PanelState
          variant="error"
          role="alert"
          title={text.deniedTitle}
          message={text.deniedMessage}
          titleRef={statusHeading}
        />
      ) : (
        <>
          {!online && !hasResponse && status !== "loading" && (
            <PanelState
              variant="offline"
              role="status"
              title={common.offlineEmpty}
              message={text.offline}
            />
          )}
          {hasResponse && (!online || refreshIssue) && (
            <PanelState
              variant="stale"
              role={online && !refreshing ? "alert" : "status"}
              message={
                !online
                  ? text.offlineResponse
                  : text.refreshFailed(
                      refreshIssue === "storage"
                        ? common.storage
                        : common.network,
                    )
              }
              action={
                online &&
                refreshIssue && (
                  <PanelRetry
                    aria-label={
                      pageRetry && !searching ? text.retryRefresh : undefined
                    }
                    data-directory-retry={
                      keyboardRetry === "refresh" &&
                      !searching &&
                      refreshing &&
                      retryReason
                        ? ""
                        : undefined
                    }
                    aria-disabled={refreshDisabled || undefined}
                    aria-busy={refreshing || undefined}
                    onKeyDown={(event) =>
                      guardButtonActivation(event, refreshDisabled)
                    }
                    onClick={(event) => {
                      if (refreshDisabled) return;
                      setKeyboardRetry(event.detail === 0 ? "refresh" : null);
                      setRetryReason(refreshIssue);
                      void (searching
                        ? model?.search.retry()
                        : model?.list.refresh());
                    }}
                  >
                    {common.retry}
                  </PanelRetry>
                )
              }
            />
          )}
          {!!rows.length && (
            <ul aria-label={text.available} data-directory-rows>
              {rows.map((row) => (
                <DirectoryChannelRow
                  key={row.id}
                  id={row.id}
                  title={row.displayName}
                  name={row.displayName}
                  purpose={row.purpose}
                  fallback={directoryCopy[language].public}
                  kind="public"
                  meta={text.join}
                  onClick={(event) => {
                    opener.current = event.currentTarget;
                    setSelected(row);
                  }}
                />
              ))}
            </ul>
          )}
          {online && !hasResponse && failed && (
            <PanelState
              variant="error"
              role="alert"
              title={searching ? text.searchFailed : text.loadFailed}
              message={status === "storage" ? common.storage : common.network}
              action={
                <PanelRetry
                  ref={edge}
                  onClick={retryFirstRead}
                  onKeyDown={(event) => guardButtonActivation(event)}
                >
                  {common.retry}
                </PanelRetry>
              }
            />
          )}
          {hasResponse && !rows.length && !tail && (
            <PanelState
              variant="empty"
              role="status"
              titleRef={statusHeading}
              title={
                search?.query ? directoryCopy[language].noMatches : text.none
              }
              message={
                search?.query
                  ? directoryCopy[language].changeQueryOrTab
                  : text.noneHint
              }
            />
          )}
          {rows.length > 0 && !tail && !searching && (
            <p role="status">{text.end}</p>
          )}
          {tail &&
            hasResponse &&
            (status === "ready" ||
              (online && (status === "loading" || failed))) && (
              <PageEdge
                surface="list"
                loading={status === "loading"}
                failed={failed}
                description={
                  failed
                    ? status === "storage"
                      ? common.storage
                      : text.moreError
                    : status === "loading"
                      ? text.loading
                      : undefined
                }
              >
                {(status !== "loading" || retryingPage) && (
                  <button
                    className="page-edge__action text-action"
                    type="button"
                    ref={edge}
                    aria-label={
                      pageRetry && refreshFailure ? text.retryPage : undefined
                    }
                    data-directory-retry={
                      keyboardRetry === "page" && retryingPage ? "" : undefined
                    }
                    aria-disabled={retryingPage || undefined}
                    aria-busy={retryingPage || undefined}
                    onKeyDown={(event) =>
                      guardButtonActivation(event, retryingPage)
                    }
                    disabled={!online || refreshing}
                    onClick={(event) => {
                      if (retryingPage) return;
                      if (failed) {
                        setKeyboardRetry(event.detail === 0 ? "page" : null);
                        void model?.list.retry();
                      } else void model?.list.more();
                    }}
                  >
                    {pageRetry ? common.retry : text.more}
                  </button>
                )}
              </PageEdge>
            )}
          {active && selected && (
            <DirectoryJoinDialog
              key={`${teamId}:${selected.id}`}
              teamId={teamId}
              {...{
                account,
                channel: selected,
                state,
                online,
                language,
                refresh,
                choose,
                close,
                sessionIssue,
              }}
            />
          )}
        </>
      )}
    </section>
  );
  useDirectoryStart(scroll, initial, active, rows);
  return (
    <DirectoryPosition
      key={selectedTab ? "available" : "inactive"}
      scroll={scroll}
      visible={active}
      query={query}
      rows={rows}
      layout={[
        language,
        membershipKnown,
        denied,
        online,
        status,
        hasResponse,
        refreshIssue,
        tail,
      ]}
    >
      {content}
    </DirectoryPosition>
  );
}
