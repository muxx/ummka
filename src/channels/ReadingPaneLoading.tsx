import {
  createContext,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useMemo,
} from "react";
import type { EntryLanguage } from "../entry/language.ts";
import { ListLoading, ListRefresh, LoadingStatus } from "./ListLoading.tsx";
import { PaneVisible } from "./pane-visible.ts";
import type { HistoryRefreshFailure } from "./RefreshStatus.tsx";
import { useDelayedVisibility } from "./use-delayed-visibility.ts";

export type ThreadPhase =
  | "opening"
  | "refreshing"
  | {
      checkingLink?: object;
      failure?: HistoryRefreshFailure;
      refreshed?: HistoryRefreshFailure["viewport"];
    }
  | null;
export const ThreadProgress = createContext<
  ((phase: ThreadPhase) => void) | null
>(null);
const ShowStatus = createContext(false);

// A single opening can pass through the inbox placeholder, a pending link
// and the reply feed. Only the location of the status changes at handoff.
export function ThreadOpening({
  children,
  waiting,
}: {
  children: ReactNode;
  waiting: boolean;
}) {
  const visible = useContext(PaneVisible);
  const show = useDelayedVisibility(visible && waiting);
  return <ShowStatus value={show}>{children}</ShowStatus>;
}

function useThreadProgress(phase: NonNullable<ThreadPhase>) {
  const report = useContext(ThreadProgress);
  useLayoutEffect(() => {
    if (!report) return;
    report(phase);
    return () => report(null);
  }, [report, phase]);
  return !!report;
}

export function ThreadRefreshIndicator({
  phase,
  language,
  allowed = true,
}: {
  phase: ThreadPhase;
  language: EntryLanguage;
  allowed?: boolean;
}) {
  const request = typeof phase === "object" && phase?.checkingLink;
  return (
    <ListRefresh
      language={language}
      history
      active={allowed && (request || phase === "refreshing")}
      delayMs={request ? 3_000 : undefined}
    />
  );
}

export function ThreadRefreshing({
  status = "refreshing",
  checkingLink,
}: {
  status?: NonNullable<ThreadPhase>;
  checkingLink?: object;
}) {
  const phase = useMemo(
    () => (checkingLink ? { checkingLink } : status),
    [checkingLink, status],
  );
  useThreadProgress(phase);
  return null;
}

export function ReadingPaneLoading({ message }: { message: string }) {
  const thread = useThreadProgress("opening");
  const visible = useContext(ShowStatus);
  return (
    <div className="reading-pane-loading">
      {thread ? (
        <LoadingStatus visible={visible} message={message} />
      ) : (
        <ListLoading message={message} />
      )}
    </div>
  );
}
