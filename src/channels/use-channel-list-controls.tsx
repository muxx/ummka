import { type RefObject, useLayoutEffect, useRef, useState } from "react";
import { guardButtonActivation } from "../controls/button-activation.ts";
import { useFocusOnRemoval } from "../controls/use-focus-on-removal.ts";
import type { EntryLanguage } from "../entry/language.ts";
import {
  channelListItemAfterRemoval,
  revealChannelListItem,
} from "./ChannelListPosition.tsx";
import {
  ChannelListRetry,
  ChannelListStatus,
  channelListAttributes,
  channelListCopy,
  channelListError,
  channelListOffline,
} from "./ChannelListState.tsx";
import { ListRefresh } from "./ListLoading.tsx";
import { type RefreshCopy, useRefreshStatus } from "./RefreshStatus.tsx";
import type { useChannelListPages } from "./use-channel-list-pages.ts";
import { useDelayedVisibility } from "./use-delayed-visibility.ts";
import { useNextPageButton } from "./use-next-page-button.ts";

export function useChannelListControls<Row>({
  reading,
  scroll,
  heading,
  search,
  hidden,
  automatic = true,
  inline = false,
  online,
  accessError,
  offlineAnnouncement,
  previousDenial = false,
  language,
  copy,
  refresh,
  stateId,
  empty,
}: {
  reading: ReturnType<typeof useChannelListPages<Row>>;
  scroll: RefObject<HTMLElement | null>;
  heading: RefObject<HTMLHeadingElement | null>;
  search?: RefObject<HTMLInputElement | null>;
  hidden?: boolean;
  automatic?: boolean;
  inline?: boolean;
  online: boolean;
  accessError?: string;
  offlineAnnouncement?: string;
  previousDenial?: boolean;
  language: EntryLanguage;
  copy: { more: string; loading: string; denied: string };
  refresh?: RefreshCopy & { scope: string; keepDetailOnEmpty?: boolean };
  stateId?: string;
  empty: { title: string; message?: string };
}) {
  const { state, rows, before, next, acrossBefore, rechecking, readingMore } =
    reading;
  const { recoveredPrevious } = state;
  const status = accessError ? "denied" : state.status;
  const followedId = state.request.follow?.id;
  const t = channelListCopy[language];
  const loading = online && status === "loading";
  const failed = status === "failed";
  const warm = online && rechecking && (loading || failed);
  const edge = online && readingMore && (loading || failed);
  const above = edge && acrossBefore;
  const enough = status === "ready" && online && !hidden;
  const [retrying, setRetrying] = useState(false);
  const keepFocus = useRef<{
    index: number;
    previous?: Set<string>;
    removal?: { ids: string[]; index: number };
  } | null>(null);
  const retryButton = useRef<HTMLButtonElement>(null);
  const headerRetry = useRef<HTMLButtonElement>(null);
  const noticeHeading = useRef<HTMLHeadingElement>(null);
  // A disconnect can remove the retry before a later grant removes the refusal.
  const retainDenialFocus = useFocusOnRemoval(heading, noticeHeading);
  const retainRetryFocus = useFocusOnRemoval(noticeHeading, retryButton);
  function more(page: number, button: HTMLButtonElement) {
    if (button === document.activeElement)
      keepFocus.current = {
        index: page === before ? 0 : rows.length,
        previous: new Set(rows.map(reading.id)),
      };
    reading.more(page);
  }
  const first = useNextPageButton(
    enough && automatic ? before : null,
    more,
    true,
  );
  const last = useNextPageButton(enough && automatic ? next : null, more);
  useLayoutEffect(() => {
    if (loading || hidden) return;
    const pending = keepFocus.current;
    keepFocus.current = null;
    const active = document.activeElement;
    if (retrying) setRetrying(false);
    if (status === "denied") {
      if (
        active === document.body ||
        active === heading.current ||
        active === search?.current
      ) {
        // A live grant can return without navigation and remove the notice.
        const target = accessError ? heading : noticeHeading;
        target.current?.focus({ preventScroll: true });
      }
      return;
    }
    if (
      pending === null ||
      (active !== document.body &&
        active !== retryButton.current &&
        active !== headerRetry.current &&
        active !== first.current &&
        active !== last.current)
    )
      return;
    const pane = scroll.current;
    const cards = pane?.querySelectorAll<HTMLElement>(
      "[data-channel-list-row]",
    );
    if (status === "ready" && pane && cards?.length) {
      const followed = followedId
        ? Array.from(cards).find(
            (row) => row.dataset.channelListRow === followedId,
          )
        : undefined;
      if (followed) {
        const action =
          followed.querySelector<HTMLButtonElement>(
            "[data-channel-list-action]",
          ) ?? followed;
        action.focus({ preventScroll: true });
        revealChannelListItem(pane, action);
        return;
      }
      if (pending.removal) {
        const { ids, index } = pending.removal;
        const neighbor = channelListItemAfterRemoval(
          pane,
          ids,
          index,
          recoveredPrevious,
        );
        if (neighbor) {
          neighbor.focus({ preventScroll: true });
          revealChannelListItem(pane, neighbor);
          return;
        }
      }
      if (recoveredPrevious) {
        pane.scrollTop = pane.scrollHeight;
        cards.item(cards.length - 1).focus({ preventScroll: true });
        return;
      }
    }
    // A globally sorted page can insert new rows before every existing row.
    const previous = pending.previous;
    const added =
      previous && cards
        ? Array.from(cards).find(
            (row) => !previous.has(row.dataset.channelListRow ?? ""),
          )
        : undefined;
    const preferred = state.request.kind === "first" ? search?.current : added;
    const target =
      status === "failed"
        ? warm
          ? headerRetry.current
          : retryButton.current
        : (preferred ??
          cards?.item(pending.index) ??
          noticeHeading.current ??
          last.current ??
          cards?.item(cards.length - 1) ??
          heading.current);
    const focusTarget = target?.hasAttribute("data-channel-list-row")
      ? (target.querySelector<HTMLButtonElement>(
          'button:enabled:not([aria-disabled="true"]), input[type="checkbox"]:enabled',
        ) ?? (target.hasAttribute("tabindex") ? target : heading.current))
      : target;
    focusTarget?.focus({ preventScroll: true });
    if (pane && added && focusTarget) revealChannelListItem(pane, focusTarget);
  }, [
    accessError,
    first,
    followedId,
    heading,
    hidden,
    last,
    loading,
    recoveredPrevious,
    retrying,
    scroll,
    search,
    state.request.kind,
    status,
    warm,
  ]);

  const showInlineRefresh = useDelayedVisibility(inline && warm && loading);
  function repeat(button: HTMLButtonElement | null) {
    if (!button || retrying) return;
    button.focus({ preventScroll: true });
    rememberRetryPosition();
    setRetrying(true);
    reading.retry();
  }
  function rememberRetryPosition() {
    const removalId = state.request.removalId;
    const cards = removalId
      ? scroll.current?.querySelectorAll<HTMLElement>("[data-channel-list-row]")
      : undefined;
    const ids = Array.from(
      cards ?? [],
      (row) => row.dataset.channelListRow ?? "",
    );
    const removalIndex = removalId ? ids.indexOf(removalId) : -1;
    keepFocus.current = {
      index: edge && !above ? rows.length : 0,
      previous: edge ? new Set(rows.map(reading.id)) : undefined,
      removal: removalIndex >= 0 ? { ids, index: removalIndex } : undefined,
    };
  }
  const checking = loading && !!state.request.retry;
  const activeWarning = warm && (failed || checking) ? refresh : undefined;
  const warning = useRefreshStatus(
    activeWarning
      ? {
          viewport: scroll,
          scope: activeWarning.scope,
          storage: false,
          busy: checking,
          restoreFocus: () => heading.current?.focus({ preventScroll: true }),
          retry: () => {
            // A member action takes priority over the header when its row
            // or its replacement is available after the read.
            if (followedId || state.request.removalId) rememberRetryPosition();
            reading.retry();
          },
        }
      : undefined,
    language,
    !hidden,
    activeWarning && !state.pages.length && !activeWarning.keepDetailOnEmpty
      ? {
          ...activeWarning,
          detail: state.request.restarted ? t.restart : t.failed,
          reserveDetail: activeWarning.detail,
        }
      : activeWarning && before !== null
        ? { ...activeWarning, reserveDetail: t.restart }
        : (refresh ?? { reason: t.updateFailed, detail: t.updateAnnouncement }),
    "collection",
  );
  const exhausted = !rows.length && next === null && state.pages.length > 0;
  // A prior denial explains the hidden rows while a fresh read can still retry.
  const notice =
    status === "denied" || previousDenial
      ? { variant: "error" as const, title: accessError ?? copy.denied }
      : !online
        ? offlineAnnouncement
          ? null
          : channelListOffline(language)
        : !warm && (failed || retrying)
          ? channelListError(language, edge)
          : !warm && loading
            ? {
                variant:
                  edge || inline ? ("pending" as const) : ("loading" as const),
                message: edge ? t.loadingMore : copy.loading,
              }
            : exhausted
              ? { variant: "empty" as const, ...empty }
              : null;
  const waitingOnBoundary =
    edge && loading && !retrying && keepFocus.current !== null;
  const statusBlock = (
    <ChannelListStatus
      language={language}
      notice={waitingOnBoundary ? null : notice}
      heading={previousDenial ? retainDenialFocus : noticeHeading}
      edge={edge}
      stateId={stateId}
      announcement={
        offlineAnnouncement ??
        // An open or dismissed explanation already owns this result. Do
        // not announce the previously empty list as a new answer.
        (activeWarning
          ? warning.announcement || ""
          : warm && failed
            ? t.updateAnnouncement
            : undefined)
      }
      retry={
        online && !warm && (failed || retrying)
          ? {
              running: retrying,
              button: previousDenial ? retainRetryFocus : retryButton,
              read: () => repeat(retryButton.current),
            }
          : undefined
      }
    />
  );
  function button(top: boolean) {
    const page = top ? before : next;
    const currentEdge = edge && top === above;
    const waiting = waitingOnBoundary && currentEdge;
    if ((page === null || currentEdge) && !waiting) return null;
    return (
      <button
        ref={top ? first : last}
        className="channel-list-more"
        type="button"
        aria-busy={waiting || undefined}
        aria-disabled={!enough || waiting || undefined}
        disabled={!enough && !waiting}
        onKeyDown={(event) => guardButtonActivation(event, !enough || waiting)}
        onClick={(event) => {
          if (enough && page !== null) more(page, event.currentTarget);
        }}
      >
        {waiting ? t.loadingMore : copy.more}
      </button>
    );
  }

  const retry = refresh
    ? warning.indicator
    : warm &&
      (failed || retrying) && (
        <ChannelListRetry
          language={language}
          button={headerRetry}
          running={retrying}
          read={() => repeat(headerRetry.current)}
          inline={inline}
        />
      );
  return {
    listAttributes: channelListAttributes(notice, loading),
    empty: exhausted,
    notice,
    progress:
      !inline &&
      (retry || (
        <ListRefresh active={warm && loading && !hidden} language={language} />
      )),
    headerStatus:
      inline &&
      (retry ||
        (showInlineRefresh && (
          <span className="panel-text--secondary">{t.updating}</span>
        ))),
    top: (
      <>
        {above && statusBlock}
        {button(true)}
      </>
    ),
    bottom: (
      <>
        {!above && statusBlock}
        {button(false)}
      </>
    ),
  };
}
