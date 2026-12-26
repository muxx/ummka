import {
  createContext,
  type ReactNode,
  useContext,
  useLayoutEffect,
} from "react";
import { ListLoading, LoadingStatus } from "./ListLoading.tsx";
import { PaneVisible } from "./pane-visible.ts";
import { useDelayedVisibility } from "./use-delayed-visibility.ts";

type Phase = "opening" | "refreshing" | null;
export const ThreadProgress = createContext<((phase: Phase) => void) | null>(
  null,
);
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

function useThreadProgress(phase: NonNullable<Phase>) {
  const report = useContext(ThreadProgress);
  useLayoutEffect(() => {
    if (!report) return;
    report(phase);
    return () => report(null);
  }, [report, phase]);
  return !!report;
}

export function ThreadRefreshing() {
  useThreadProgress("refreshing");
  return null;
}

export function ReadingPaneLoading({
  message,
  active,
}: {
  message: string;
  active?: boolean;
}) {
  const thread = useThreadProgress("opening");
  const visible = useContext(ShowStatus);
  return (
    <div className="reading-pane-loading">
      {thread ? (
        <LoadingStatus visible={visible} message={message} />
      ) : (
        <ListLoading message={message} active={active} />
      )}
    </div>
  );
}
