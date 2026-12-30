import {
  Component,
  type MouseEvent,
  type ReactNode,
  type RefObject,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { guardButtonActivation } from "../controls/button-activation.ts";
import type { EntryLanguage } from "../entry/language.ts";
import { CustomStatusName } from "./CustomUserStatus.tsx";
import { draftCopy } from "./draft-copy.ts";
import { ListLoading, ListRefresh } from "./ListLoading.tsx";
import { atListStart, firstVisibleRowIndex } from "./list-viewport.ts";
import { PageEdge } from "./PageEdge.tsx";
import { PanelRetry, PanelState } from "./PanelState.tsx";
import { PostSummary, useSummaryDates } from "./PostSummary.tsx";
import { ProfileAvatar } from "./ProfileAvatar.tsx";
import { PaneVisible } from "./pane-visible.ts";
import { useRefreshStatus } from "./RefreshStatus.tsx";
import {
  type OpenListThreadFollowing,
  ThreadActions,
  type ThreadReadCommands,
} from "./ThreadActions.tsx";
import { formatReplyCount, type TimelineAuthor } from "./TimelinePost.tsx";
import {
  hasThreadReadPreview,
  type ThreadInboxPlace,
  threadReadAction,
} from "./thread-inbox.ts";
import { threadInboxCopy } from "./thread-inbox-copy.ts";
import { playThreadSelectionMotion } from "./thread-selection-motion.ts";
import type {
  ThreadInboxModel,
  ThreadInboxRow,
} from "./use-workspace-thread-inbox.ts";
import type { ReportWorkspaceFeedback } from "./WorkspaceFeedback.tsx";
import { workspaceCopy } from "./workspace-copy.ts";
import "./thread-inbox.css";

type State = ReturnType<ThreadInboxModel["getSnapshot"]>;
type ScrollPlace = ThreadInboxPlace["position"];

function failedRead(status: State["page"]["status"]) {
  return status === "network" || status === "storage";
}

export function ThreadInboxRefresh({
  model,
  state,
  language,
  scroller,
  online,
}: {
  model: ThreadInboxModel;
  state: State;
  language: EntryLanguage;
  scroller: RefObject<HTMLDivElement | null>;
  online: boolean;
}) {
  const { tab, page, totals } = state;
  const text = threadInboxCopy[language];
  const visible = useContext(PaneVisible);
  const refreshing = page.status === "loading" && !!page.refreshing;
  const list = page.refreshFailure;
  const count = totals.refreshFailure;
  // A combined retry can succeed on one source while the other is still
  // pending. Report each recovered snapshot independently of the warning.
  const previous = useRef({ tab, list, count });
  const [success, setSuccess] = useState("");
  useLayoutEffect(() => {
    const before = previous.current;
    previous.current = { tab, list, count };
    setSuccess(
      visible
        ? [
            before.tab === tab &&
              before.list &&
              !list &&
              page.status === "ready" &&
              text.listUpdated,
            before.count &&
              !count &&
              totals.status === "ready" &&
              text.countUpdated,
          ]
            .filter(Boolean)
            .join(". ")
        : "",
    );
  }, [tab, list, count, page.status, totals.status, visible, text]);
  const both = list && count;
  const storage = list === "storage" || count === "storage";
  const reason = both
    ? text.bothRefreshError
    : list
      ? text.refreshError
      : text.countsRefreshError;
  const detail = [
    storage && workspaceCopy[language].storage,
    list === "network" && workspaceCopy[language].network,
    count && totals.serverError
      ? text.countsServer
      : !online && !storage && text.countsOffline,
    both ? text.previousBoth : list ? text.previousList : text.previousCounts,
  ]
    .filter(Boolean)
    .join(" ");
  const header = useRefreshStatus(
    list || count
      ? {
          viewport: scroller,
          storage,
          busy:
            (!!list && (page.status === "loading" || state.waitingForTotals)) ||
            (!!count &&
              (totals.status === "loading" || state.awaitingCountReceipt)),
          retry() {
            if (list) void model.retryPage();
            if (count) void model.refreshTotals();
          },
        }
      : undefined,
    language,
    visible,
    {
      reason,
      detail,
      retryLabel: !list ? text.countsRetry : undefined,
      success,
    },
    "collection",
  );
  return (
    <>
      <span className="list-announcement" aria-live="polite">
        {header.announcement}
      </span>
      <span className="list-announcement" aria-live="polite">
        {header.success}
      </span>
      {/* Keep progress adjacent to the header actions for their shared spacing. */}
      {header.indicator ?? (
        <ListRefresh key={tab} active={refreshing} language={language} />
      )}
    </>
  );
}

function listPlace(list: HTMLElement): ScrollPlace {
  return atListStart(list.scrollTop) ? { top: 0, offset: 0 } : rowPlace(list);
}

// An explicit return to an opened discussion follows the original row even at the top.
function rowPlace(list: HTMLElement | null): ScrollPlace {
  if (!list) return { top: 0, offset: 0 };
  const top = list.getBoundingClientRect().top;
  const rows = list.querySelectorAll<HTMLElement>("[data-inbox-id]");
  const row = rows[firstVisibleRowIndex(rows, top)];
  return {
    top: list.scrollTop,
    id: row?.dataset.inboxId,
    offset: row ? row.getBoundingClientRect().top - top : 0,
  };
}
export function inboxListPlace(
  list: HTMLElement | null | undefined,
  state: State,
): ThreadInboxPlace {
  const position = rowPlace(list ?? null);
  const rows = state.page.rows ?? [];
  const index = Math.max(
    0,
    rows.findIndex((row) => row.id === position.id),
  );
  return {
    tab: state.tab,
    id: position.id ?? rows[0]?.id ?? "",
    index,
    restoreRowLimit: index + 2,
    position,
  };
}
function restoreList(list: HTMLElement, place?: ScrollPlace) {
  const row = place?.id
    ? list.querySelector<HTMLElement>(`[data-inbox-id="${place.id}"]`)
    : null;
  if (row && place)
    list.scrollTop +=
      row.getBoundingClientRect().top -
      list.getBoundingClientRect().top -
      place.offset;
  else list.scrollTop = place?.top ?? 0;
}
type PositionProps = {
  model: ThreadInboxModel;
  tab: State["tab"];
  rows: State["page"]["rows"];
  countsVisible: boolean;
  visible: boolean;
  scroller: RefObject<HTMLDivElement | null>;
  id: string;
  labelledBy: string;
  children: ReactNode;
};
type PositionSnapshot = {
  place: ScrollPlace;
  focus?: { rows: HTMLButtonElement[]; index: number };
};
class ThreadInboxPosition extends Component<
  PositionProps,
  object,
  PositionSnapshot | null
> {
  componentDidMount() {
    const { model, tab, scroller } = this.props;
    if (scroller.current)
      restoreList(scroller.current, model.listPosition(tab));
  }

  getSnapshotBeforeUpdate(previous: PositionProps) {
    const { countsVisible, tab, rows, scroller, visible } = this.props;
    const list = scroller.current;
    if (!previous.visible || !list?.getClientRects().length) return null;
    if (!visible || previous.tab !== tab) {
      previous.model.rememberListPosition(previous.tab, listPlace(list));
      return null;
    }
    if (previous.rows === rows && previous.countsVisible === countsVisible)
      return null;
    const active = list.ownerDocument.activeElement;
    const snapshot: PositionSnapshot = {
      place: listPlace(list),
    };
    if (previous.rows !== rows && active && list.contains(active)) {
      const buttons = Array.from(
        list.querySelectorAll<HTMLButtonElement>("[data-inbox-id]"),
      );
      const row = active.closest("li");
      const index = buttons.findIndex((button) => row?.contains(button));
      if (index >= 0) snapshot.focus = { rows: buttons, index };
    }
    return snapshot;
  }

  componentDidUpdate(
    previous: PositionProps,
    _state: unknown,
    snapshot: PositionSnapshot | null,
  ) {
    const { model, tab, scroller, visible, labelledBy } = this.props;
    const list = scroller.current;
    if (!visible || !list) return;
    if (!previous.visible || previous.tab !== tab)
      restoreList(list, model.listPosition(tab));
    else if (snapshot) {
      restoreList(list, snapshot.place);
      const { focus } = snapshot;
      const document = list.ownerDocument;
      if (
        !focus ||
        focus.rows[focus.index].isConnected ||
        document.activeElement !== document.body
      )
        return;
      for (let distance = 1; distance < focus.rows.length; distance++) {
        const next = focus.rows[focus.index + distance];
        const previous = focus.rows[focus.index - distance];
        const neighbor = next?.isConnected ? next : previous;
        if (neighbor?.isConnected) {
          neighbor.focus();
          return;
        }
      }
      const rows = list.querySelectorAll<HTMLButtonElement>("[data-inbox-id]");
      (
        rows[Math.min(focus.index, rows.length - 1)] ??
        document.getElementById(labelledBy)
      )?.focus();
    }
  }

  componentWillUnmount() {
    const { model, tab, scroller } = this.props;
    if (scroller.current?.getClientRects().length)
      model.rememberListPosition(tab, listPlace(scroller.current));
  }

  render() {
    const { scroller, id, labelledBy, children } = this.props;
    return (
      <div
        ref={scroller}
        role="tabpanel"
        tabIndex={-1}
        id={id}
        aria-labelledby={labelledBy}
        className="inbox-scroll"
      >
        {children}
      </div>
    );
  }
}
const tabs = ["followed", "unread"] as const;
export function ThreadInboxPane({
  model,
  scroller,
  state,
  online = true,
  visible: routeVisible = true,
  selected,
  selectionOffset,
  threadOpen = false,
  readCommands,
  compact = false,
  choose,
  onNavigate,
  place,
  finishListReturn,
  returnViewport,
  didRestoreViewport,
  capture,
  locale,
  author,
  channel,
}: {
  model: ThreadInboxModel;
  state: State;
  scroller: RefObject<HTMLDivElement | null>;
  online?: boolean;
  visible?: boolean;
  selected?: string;
  selectionOffset?: number;
  threadOpen?: boolean;
  readCommands?: ThreadReadCommands & {
    report: ReportWorkspaceFeedback;
    openFollowing?: OpenListThreadFollowing;
  };
  compact?: boolean;
  choose: (
    row: ThreadInboxRow,
    selectionOffset: number | undefined,
    onOpen: () => void,
  ) => void;
  onNavigate?: () => void;
  place?: ThreadInboxPlace;
  finishListReturn: (place: ThreadInboxPlace) => void;
  returnViewport: "waiting" | "ready" | "applied";
  didRestoreViewport: (place: ThreadInboxPlace) => void;
  capture?: (place: ThreadInboxPlace) => void;
  locale: EntryLanguage;
  author: TimelineAuthor;
  channel: (id: string) => string | undefined;
}) {
  const paneVisible = useContext(PaneVisible);
  const visible = paneVisible && routeVisible;
  const { tab, page, totals, awaitingEarlier } = state;
  const text = threadInboxCopy[locale],
    workspace = workspaceCopy[locale];
  const prefix = useId();
  const edge = useRef<HTMLDivElement>(null);
  const restore = useRef<{
    tab: State["tab"];
    // Rows already visible when the reader activates a page request.
    existing?: Set<string>;
    control: HTMLElement;
  } | null>(null);
  const [notice, setNotice] = useState("");
  const dates = useSummaryDates(locale);
  const today = dates.dayKey.format(Date.now());
  const rows = useMemo(
    () => (page.rows ?? []).filter((row) => row.post || row.removedRoot),
    [page.rows],
  );
  const origin = useRef<ThreadInboxPlace | null>(null);
  const lastSelection = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (!selected || !selectionOffset) return;
    const row = scroller.current
      ?.querySelector(`[data-inbox-id="${CSS.escape(selected)}"]`)
      ?.closest("li");
    if (row)
      return playThreadSelectionMotion(row, {
        kind: "row",
        offset: selectionOffset,
      });
  }, [scroller, selected, selectionOffset]);
  useLayoutEffect(() => {
    if (place) {
      origin.current = null;
      lastSelection.current = undefined;
    }
  }, [place]);
  useLayoutEffect(() => {
    const list = scroller.current;
    if (
      !place ||
      !visible ||
      selected ||
      threadOpen ||
      place.tab !== tab ||
      !list
    )
      return;
    // Back transfers focus when it reveals the list, even while pages are loading.
    const opener = list.querySelector<HTMLElement>(
      `[data-inbox-id="${place.id}"]`,
    );
    (opener ?? list).focus({ preventScroll: true });
  }, [scroller, place, visible, selected, threadOpen, tab]);
  useLayoutEffect(() => {
    const list = scroller.current;
    if (!place || !visible || tab !== place.tab || !list) return;
    if (returnViewport === "waiting") return;
    if (returnViewport === "ready") {
      restoreList(list, place.position);
      didRestoreViewport(place);
    }
    if (selected || threadOpen) return;
    if (!restore.current && list.ownerDocument.activeElement === list) {
      const opener = rows.find((row) => row.id === place.id);
      if (
        !opener &&
        page.nextBefore &&
        (page.rows?.length ?? 0) < place.restoreRowLimit &&
        (page.status === "ready" || page.status === "loading")
      ) {
        // Look for the opener within the saved range while Back owns focus.
        // The viewport has already been restored independently.
        if (page.status === "ready") void model.loadMore();
        return;
      }
      const row = opener ?? rows[Math.min(place.index, rows.length - 1)];
      const target = row
        ? list.querySelector<HTMLElement>(`[data-inbox-id="${row.id}"]`)
        : list.ownerDocument.getElementById(`${prefix}-${tab}`);
      target?.focus({ preventScroll: true });
    }
    finishListReturn(place);
  }, [
    scroller,
    model,
    page,
    place,
    visible,
    tab,
    selected,
    threadOpen,
    rows,
    prefix,
    returnViewport,
    didRestoreViewport,
    finishListReturn,
  ]);
  function openRow(row: ThreadInboxRow, index: number) {
    const list = scroller.current;
    const previous =
      selected &&
      list?.querySelector(`[data-inbox-id="${CSS.escape(selected)}"]`);
    const target = list?.querySelector(
      `[data-inbox-id="${CSS.escape(row.id)}"]`,
    );
    const offset =
      previous && target
        ? previous.getBoundingClientRect().top -
          target.getBoundingClientRect().top
        : 0;
    onNavigate?.();
    choose(row, selected === row.id ? undefined : offset, () => {
      if (!origin.current || place) {
        const rawIndex = page.rows?.findIndex((item) => item.id === row.id);
        origin.current = {
          tab,
          id: row.id,
          index,
          // Include the next row so the old position still has a neighbor if the opener disappears.
          restoreRowLimit: Math.max(index, rawIndex ?? index) + 2,
          position: rowPlace(scroller.current),
        };
      }
      lastSelection.current = row.id;
      capture?.(origin.current);
    });
  }
  useLayoutEffect(() => {
    const opener = origin.current;
    if (!visible) {
      if (!selected && !threadOpen) origin.current = null;
      return;
    }
    if (selected || threadOpen || !opener) return;
    if (opener.tab !== tab) {
      void model.show(opener.tab);
      return;
    }
    if (page.status === "idle" || page.status === "loading") return;
    origin.current = null;
    const current = lastSelection.current;
    lastSelection.current = undefined;
    const list = scroller.current;
    queueMicrotask(() => {
      if (!list?.isConnected) return;
      restoreList(list, opener.position);
      const selectedRow =
        current === opener.id
          ? undefined
          : rows.find((row) => row.id === current);
      const target =
        selectedRow ??
        rows.find((row) => row.id === opener.id) ??
        rows[Math.min(opener.index, rows.length - 1)];
      const control = target
        ? list.querySelector<HTMLElement>(`[data-inbox-id="${target.id}"]`)
        : document.getElementById(`${prefix}-${tab}`);
      control?.focus({ preventScroll: !selectedRow });
    });
  }, [
    scroller,
    model,
    page.status,
    rows,
    selected,
    threadOpen,
    tab,
    prefix,
    visible,
  ]);
  // A replacement read owns the header. Keep the existing cursor control
  // mounted so the scroll range cannot shrink under the last visible row.
  const error =
    !page.refreshFailure && !["idle", "loading", "ready"].includes(page.status);
  const restoredEdge = page.restored && rows.length > 0;
  const loadingPage = !page.refreshing && page.status === "loading";
  const cursorUnavailable = !error && page.status !== "ready";
  const countsError = !totals.value && failedRead(totals.status);
  const retryCounts = useRef<HTMLButtonElement>(null);
  const retrying = useRef(false);
  const tabsNode = useRef<HTMLDivElement>(null);
  const countsPending = totals.status === "loading" || totals.status === "idle";
  const countsMessage = countsError
    ? [
        text.countsInitialError,
        totals.serverError
          ? text.countsServer
          : !online
            ? text.countsOffline
            : totals.status === "storage"
              ? workspace.storage
              : "",
      ]
        .filter(Boolean)
        .join(" ")
    : "";
  const showCountRetry = countsError || (countsPending && retrying.current);
  useLayoutEffect(() => {
    if (countsPending || countsError || !retrying.current) return;
    if (
      document.activeElement === retryCounts.current ||
      document.activeElement === document.body
    )
      tabsNode.current
        ?.querySelector<HTMLElement>("[aria-selected=true]")
        ?.focus({ preventScroll: true });
    retrying.current = false;
  }, [countsPending, countsError]);
  function switchTo(next: State["tab"]) {
    if (next === tab) return;
    onNavigate?.();
    restore.current = null;
    setNotice("");
    void model.show(next);
  }
  useEffect(() => {
    const node = edge.current;
    if (
      !visible ||
      !node ||
      !rows.length ||
      awaitingEarlier ||
      !page.nextBefore ||
      page.status !== "ready"
    )
      return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (
          entries.some((entry) => entry.isIntersecting) &&
          model.getSnapshot().tab === tab
        )
          void model.loadMore();
      },
      { root: scroller.current },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [
    scroller,
    model,
    tab,
    page.nextBefore,
    page.status,
    rows.length,
    visible,
    awaitingEarlier,
  ]);
  useEffect(() => {
    if (!visible) return;
    function leaveFooter(event: FocusEvent) {
      const saved = restore.current;
      const target = event.target;
      if (target !== retryCounts.current) retrying.current = false;
      if (
        saved &&
        target instanceof Node &&
        target !== saved.control &&
        !edge.current?.contains(target)
      )
        restore.current = null;
    }
    document.addEventListener("focusin", leaveFooter);
    return () => document.removeEventListener("focusin", leaveFooter);
  }, [visible]);
  useLayoutEffect(() => {
    const saved = restore.current;
    if (!visible) {
      restore.current = null;
      return;
    }
    if (!saved || saved.tab !== tab) return;
    const panel = scroller.current;
    const active = document.activeElement;
    if (
      page.status === "loading" ||
      page.status === "idle" ||
      (!error && awaitingEarlier)
    ) {
      if (panel && !saved.control.isConnected && active === document.body) {
        saved.control = panel;
        panel.focus({ preventScroll: true });
      }
      return;
    }
    if (
      !panel ||
      (active !== document.body &&
        active !== saved.control &&
        !edge.current?.contains(active))
    ) {
      restore.current = null;
      return;
    }
    if (error) {
      const retry = edge.current?.querySelector("button");
      if (retry) saved.control = retry;
      else restore.current = null;
      retry?.focus();
      return;
    }
    if (place?.tab === tab && returnViewport !== "applied" && saved.existing) {
      // A retry that finishes a link return has a different destination from
      // ordinary pagination. Focusing a new page's first row would scroll again.
      if (returnViewport === "waiting") return;
      restore.current = null;
      const anchor =
        place.position.id &&
        panel.querySelector<HTMLElement>(
          `[data-inbox-id="${place.position.id}"]`,
        );
      (anchor || panel).focus({ preventScroll: true });
      return;
    }
    const existing = saved.existing;
    if (!existing) {
      const button = edge.current?.querySelector("button");
      if (button) {
        saved.control = button;
        button.focus({ preventScroll: true });
      } else {
        restore.current = null;
        (
          panel.querySelector<HTMLElement>("li:last-child [data-inbox-id]") ??
          panel
        ).focus({ preventScroll: true });
      }
      return;
    }
    restore.current = null;
    const next = rows.find(
      (row) =>
        (page.earlierThan === undefined ||
          row.lastReplyAt < page.earlierThan) &&
        !existing.has(row.id),
    );
    const target = next
      ? panel.querySelector<HTMLButtonElement>(`[data-inbox-id="${next.id}"]`)
      : null;
    if (target) target.focus();
    else if (!saved.control.isConnected)
      (
        panel.querySelector<HTMLButtonElement>("li:last-child button") ?? panel
      ).focus();
    if (!page.nextBefore) setNotice(text.end);
  }, [
    scroller,
    place,
    returnViewport,
    page.status,
    page.nextBefore,
    page.earlierThan,
    awaitingEarlier,
    rows,
    tab,
    error,
    text.end,
    visible,
  ]);
  const reason =
    page.status === "forbidden" ||
    page.status === "unauthorized" ||
    page.status === "session"
      ? workspace.forbidden
      : page.status === "storage"
        ? workspace.storage
        : page.status === "network" && !online
          ? workspace.offlineEmpty
          : workspace.network;
  const firstPage = page.rows === null;
  const offline = page.status === "network" && !online;
  function rememberPageControl(control: HTMLButtonElement, activate = false) {
    const saved = restore.current;
    if (saved?.control === control && (!activate || saved.existing)) return;
    restore.current = {
      tab,
      existing:
        activate || error ? new Set(rows.map((row) => row.id)) : undefined,
      control,
    };
  }
  function readPage(event: MouseEvent<HTMLButtonElement>) {
    const transferFocus = document.activeElement === event.currentTarget;
    if (transferFocus) {
      rememberPageControl(event.currentTarget, true);
      edge.current?.focus({ preventScroll: true });
    }
    if (error) void model.retryPage(transferFocus);
    else void model.loadMore(transferFocus);
  }
  return (
    <div className="thread-inbox">
      <div
        ref={tabsNode}
        role="tablist"
        aria-label={text.title}
        className="inbox-tabs panel-tabs"
      >
        {tabs.map((item) => (
          <button
            type="button"
            className="panel-tabs__tab"
            key={item}
            role="tab"
            id={`${prefix}-${item}`}
            tabIndex={tab === item ? 0 : -1}
            aria-selected={tab === item}
            aria-controls={`${prefix}-page`}
            aria-label={
              item === "unread" && totals.value?.totalUnreadThreads
                ? `${text.unread}, ${text.discussions}: ${totals.value.totalUnreadThreads}`
                : undefined
            }
            onClick={() => switchTo(item)}
            onKeyDown={(event) => {
              if (
                !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)
              )
                return;
              event.preventDefault();
              const next =
                event.key === "Home"
                  ? "followed"
                  : event.key === "End"
                    ? "unread"
                    : item === "followed"
                      ? "unread"
                      : "followed";
              document.getElementById(`${prefix}-${next}`)?.focus();
              switchTo(next);
            }}
          >
            <span className="panel-tabs__label">{text[item]}</span>
            {item === "unread" &&
              totals.value &&
              totals.value.totalUnreadThreads > 0 && (
                <span className="inbox-total" aria-hidden="true">
                  {totals.value.totalUnreadThreads}
                </span>
              )}
          </button>
        ))}
      </div>
      <div className="inbox-count-status" hidden={!showCountRetry}>
        <span role="status">{countsMessage}</span>
        {showCountRetry && (
          <button
            ref={retryCounts}
            type="button"
            aria-label={text.countsRetry}
            aria-disabled={countsPending}
            aria-busy={countsPending}
            onFocus={() => {
              retrying.current = true;
            }}
            onClick={() => {
              if (countsPending) return;
              retrying.current = true;
              void model.refreshTotals();
            }}
          >
            {countsPending ? text.retrying : workspace.retry}
          </button>
        )}
      </div>
      <ThreadInboxPosition
        model={model}
        tab={tab}
        rows={page.rows}
        countsVisible={showCountRetry}
        visible={visible}
        scroller={scroller}
        id={`${prefix}-page`}
        labelledBy={`${prefix}-${tab}`}
      >
        {!!rows.length && (
          <ul className="inbox-rows">
            {rows.map((row, index) => {
              const preview = hasThreadReadPreview(
                state.previewReads,
                row.id,
                row.lastReplyAt,
              );
              const unreadReplies = preview ? 0 : row.unreadReplies;
              const unreadMentions = preview ? 0 : row.unreadMentions;
              const post = row.post;
              const unread =
                unreadReplies > 0 ||
                Boolean(post && state.previewUnread.has(row.id));
              const time = new Date(row.lastReplyAt);
              const profile = post && author(post.userId);
              const name = profile?.name ?? text.person;
              const room = post ? channel(post.channelId) : undefined;
              return (
                <li key={row.id}>
                  <button
                    type="button"
                    className="inbox-entry"
                    data-inbox-id={row.id}
                    aria-current={selected === row.id ? "true" : undefined}
                    aria-description={
                      post && unread && !unreadMentions
                        ? text.unread
                        : undefined
                    }
                    data-unread={unread || undefined}
                    onClick={() => openRow(row, index)}
                    onKeyDown={(event) => {
                      if (event.key !== "ArrowDown" && event.key !== "ArrowUp")
                        return;
                      event.preventDefault();
                      const next =
                        rows[index + (event.key === "ArrowDown" ? 1 : -1)];
                      if (next) {
                        scroller.current
                          ?.querySelector<HTMLButtonElement>(
                            `[data-inbox-id="${next.id}"]`,
                          )
                          ?.focus();
                        openRow(next, rows.indexOf(next));
                      } else if (event.key === "ArrowDown" && page.nextBefore) {
                        edge.current?.scrollIntoView({ block: "nearest" });
                        if (page.status === "ready") void model.loadMore();
                      }
                    }}
                  >
                    {post ? (
                      <>
                        <span
                          className="timeline-avatar inbox-author"
                          aria-hidden="true"
                        >
                          {profile?.avatar ?? (
                            <ProfileAvatar profile={profile?.profile}>
                              {profile ? Array.from(name)[0] : "•"}
                            </ProfileAvatar>
                          )}
                        </span>
                        <span className="inbox-row-heading">
                          <strong className="panel-text--author">
                            <CustomStatusName
                              person={profile?.profile}
                              language={locale}
                            >
                              {name}
                            </CustomStatusName>
                          </strong>
                          {row.lastReplyAt > 0 &&
                            Number.isFinite(time.getTime()) && (
                              <time
                                className="panel-text--secondary"
                                dateTime={time.toISOString()}
                              >
                                {(dates.dayKey.format(time) === today
                                  ? dates.time
                                  : dates.day
                                ).format(time)}
                              </time>
                            )}
                        </span>
                        <PostSummary post={post} locale={locale} />
                        <span className="inbox-replies panel-text--secondary">
                          <span
                            className="timeline-participants"
                            aria-hidden="true"
                          >
                            {row.participantIds.slice(0, 3).map((id) => {
                              const person = author(id);
                              return (
                                person && (
                                  <span className="timeline-avatar" key={id}>
                                    {person.avatar ?? (
                                      <ProfileAvatar profile={person.profile}>
                                        {Array.from(person.name)[0]}
                                      </ProfileAvatar>
                                    )}
                                  </span>
                                )
                              );
                            })}
                          </span>
                          {unreadReplies > 0 ? (
                            <strong>{text.newReplies(unreadReplies)}</strong>
                          ) : row.replyCount ? (
                            formatReplyCount(row.replyCount, locale)
                          ) : (
                            text.noReplies
                          )}
                          {room && (
                            <span className="inbox-channel panel-text--secondary">
                              · {room}
                            </span>
                          )}
                        </span>
                        {(unreadMentions > 0 || unread) && (
                          <span className="inbox-row-indicator">
                            {unreadMentions > 0 ? (
                              <span
                                className="inbox-mention-count"
                                role="img"
                                aria-label={workspace.formatMentions(
                                  unreadMentions,
                                )}
                              >
                                {unreadMentions > 99 ? "99+" : unreadMentions}
                              </span>
                            ) : (
                              <span
                                className="inbox-unread-dot"
                                aria-hidden="true"
                              />
                            )}
                          </span>
                        )}
                      </>
                    ) : (
                      <span
                        className="inbox-excerpt panel-text--body"
                        data-removed
                      >
                        {draftCopy[locale].deletedRoot}
                      </span>
                    )}
                  </button>
                  {post && readCommands && (
                    <ThreadActions
                      placement="list"
                      action={threadReadAction(unreadReplies, unreadMentions)}
                      commands={readCommands}
                      compact={compact}
                      model={model}
                      root={post}
                      replyCount={row.replyCount}
                      lastReplyAt={row.lastReplyAt}
                      online={online}
                      locale={locale}
                      status={readCommands.report}
                      openFollowing={readCommands.openFollowing}
                    />
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {(page.status === "ready" || page.refreshing) && !rows.length && (
          <PanelState
            variant="empty"
            role="status"
            title={
              page.rows?.length
                ? text.noRoots
                : tab === "unread"
                  ? text.noUnread
                  : text.empty
            }
          />
        )}
        {firstPage ? (
          error ? (
            <PanelState
              variant={offline ? "offline" : "error"}
              ref={edge}
              role="alert"
              title={offline ? workspace.offlineEmpty : text.firstError}
              message={offline ? text.offlineRetry : reason}
              action={
                <PanelRetry
                  onFocus={(event) => rememberPageControl(event.currentTarget)}
                  onClick={readPage}
                >
                  {workspace.retry}
                </PanelRetry>
              }
            />
          ) : (
            <ListLoading
              key={tab}
              active={routeVisible}
              ref={edge}
              message={workspace.loadingHistory}
            />
          )
        ) : (
          (error || loadingPage || page.nextBefore || restoredEdge) && (
            <PageEdge
              surface="list"
              ref={edge}
              className="page-edge--inbox"
              loading={loadingPage}
              failed={error}
              description={
                error
                  ? `${text.moreError} ${reason}`
                  : loadingPage
                    ? text.loading
                    : text.earlier
              }
            >
              {!loadingPage && (!restoredEdge || error) && (
                <button
                  className="page-edge__action text-action"
                  type="button"
                  aria-disabled={cursorUnavailable || undefined}
                  onKeyDown={(event) =>
                    guardButtonActivation(event, cursorUnavailable)
                  }
                  onFocus={(event) => rememberPageControl(event.currentTarget)}
                  onClick={cursorUnavailable ? undefined : readPage}
                >
                  {error ? workspace.retry : text.more}
                </button>
              )}
            </PageEdge>
          )
        )}
        <span aria-live="polite" className="inbox-sr">
          {notice}
        </span>
      </ThreadInboxPosition>
    </div>
  );
}
