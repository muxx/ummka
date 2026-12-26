import {
  type RefObject,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { EntryLanguage } from "../entry/language.ts";
import { collectionCopy } from "./collection-copy.ts";
import { ListLoading, ListRefresh } from "./ListLoading.tsx";
import { PanelRetry, PanelState } from "./PanelState.tsx";
import { PaneVisible } from "./pane-visible.ts";
import { useRefreshStatus } from "./RefreshStatus.tsx";

export type CollectionKind = "all" | "pins" | "mentions" | "reactions";

export function useCollectionReadNotice({
  kind,
  status,
  hasResponse,
  online,
  language,
  list,
  heading,
  refresh,
}: {
  kind: CollectionKind;
  status: string;
  hasResponse: boolean;
  online: boolean;
  language: EntryLanguage;
  list: RefObject<HTMLElement | null>;
  heading: RefObject<HTMLHeadingElement | null>;
  refresh: () => void;
}) {
  const text = collectionCopy[language];
  const name =
    kind === "all"
      ? text.saved
      : kind === "pins"
        ? text.pinsName
        : kind === "reactions"
          ? language === "ru"
            ? "Реакции"
            : "Reactions"
          : text.mentions;
  const loading = status === "loading" || (status === "idle" && online);
  const refreshing = status === "refreshing";
  const failed =
    status === "network" ||
    status === "storage" ||
    status === "unknown" ||
    (status === "idle" && !online);
  const reason =
    status === "storage"
      ? text.readStorage
      : status === "unknown"
        ? ""
        : text.readNetwork;
  const knowsNetworkFailure = kind === "all" || kind === "pins";
  // Mentions and Reactions also use "network" for unknown server errors.
  const refreshReason =
    status === "storage" || knowsNetworkFailure ? reason : "";
  const coldFailure =
    knowsNetworkFailure && !hasResponse && failed && status !== "storage";
  const failureText =
    kind === "pins" && status === "storage"
      ? text.storage
      : text.firstReadFailed(name, reason);
  const visible = useContext(PaneVisible);
  const [manual, setManual] = useState(false);
  const retrying = manual && refreshing;
  useLayoutEffect(() => {
    if (!refreshing || !online || !hasResponse) setManual(false);
  }, [refreshing, online, hasResponse]);
  const stale = hasResponse && online && (failed || retrying);
  const header = useRefreshStatus(
    stale && visible
      ? {
          viewport: list,
          busy: retrying,
          storage: status === "storage",
          retry: () => {
            setManual(true);
            refresh();
          },
        }
      : undefined,
    language,
    visible,
    {
      retryLabel: text.retryUpdate(name),
      reason: refreshReason || text.updateFailed,
      detail: text.previousResults,
    },
    "collection",
  );
  const deniedTitle = useRef<HTMLHeadingElement>(null);
  const denied = kind !== "pins" && status === "forbidden";
  const previous = useRef(status);
  const [updated, setUpdated] = useState(false);
  useLayoutEffect(() => {
    setUpdated(previous.current === "refreshing" && status === "ready");
    previous.current = status;
  }, [status]);
  useLayoutEffect(() => {
    if (
      denied &&
      (document.activeElement === document.body ||
        document.activeElement === heading.current ||
        document.activeElement === list.current)
    )
      deniedTitle.current?.focus({ preventScroll: true });
  }, [denied, heading, list]);
  const announcement =
    header.announcement && !retrying
      ? text.updateFailedAnnouncement(name, refreshReason)
      : header.announcement || (updated && online && text.updated(name));
  return {
    progress: header.indicator ?? (
      <ListRefresh active={online && refreshing} language={language} />
    ),
    notice: (
      <>
        <span
          className="list-announcement"
          role="status"
          id={header.description}
        >
          {visible && announcement}
        </span>
        {denied && (
          <PanelState
            variant="error"
            role="alert"
            titleRef={deniedTitle}
            title={
              kind === "all"
                ? text.savedDenied
                : kind === "reactions"
                  ? text.unavailable
                  : text.mentionsDenied
            }
          />
        )}
        {loading && (
          <ListLoading
            message={
              {
                all: text.loadingSaved,
                pins: text.loading,
                mentions: text.loadingMentions,
                reactions: text.loadingReactions,
              }[kind]
            }
          />
        )}
        {!hasResponse && failed && (
          <PanelState
            variant={online ? "error" : "offline"}
            role={coldFailure ? undefined : "alert"}
            title={
              coldFailure ? text.firstReadAnnouncement(name, "") : undefined
            }
            message={
              coldFailure
                ? reason
                  ? text.offlineCold
                  : text.serverList
                : failureText
            }
            action={
              <PanelRetry
                data-collection-retry=""
                onClick={() => {
                  heading.current?.focus({ preventScroll: true });
                  refresh();
                }}
              >
                {text.retry}
              </PanelRetry>
            }
          />
        )}
        {coldFailure && (
          <span className="list-announcement" role="alert">
            {text.firstReadAnnouncement(name, reason)}
          </span>
        )}
      </>
    ),
  };
}
