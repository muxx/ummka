import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { FeedbackNotice } from "../controls/FeedbackNotice.tsx";

type FeedbackOptions = {
  check?: boolean;
  announcementOnly?: boolean;
  route?: string;
};

export type ReportWorkspaceFeedback = (
  message: string,
  options?: FeedbackOptions,
) => void;

export function useWorkspaceFeedback(
  account: { lifetime?: AbortSignal },
  teamId: string,
) {
  const owner = useMemo(() => ({ account, teamId }), [account, teamId]);
  const active = useRef<typeof owner | null>(null);
  const activeRoutes = useRef<readonly string[]>([]);
  const [feedback, setFeedback] = useState<{
    owner: typeof owner;
    message: string;
    sequence: number;
    options: FeedbackOptions;
    shown: boolean;
  } | null>(null);

  useLayoutEffect(() => {
    active.current = owner;
    const clear = () =>
      setFeedback((current) => (current?.owner === owner ? null : current));
    owner.account.lifetime?.addEventListener("abort", clear, { once: true });
    return () => {
      active.current = null;
      owner.account.lifetime?.removeEventListener("abort", clear);
    };
  }, [owner]);

  const report = useCallback<ReportWorkspaceFeedback>(
    (message, options = {}) => {
      if (
        active.current !== owner ||
        owner.account.lifetime?.aborted ||
        (options.route !== undefined &&
          !activeRoutes.current.includes(options.route))
      )
        return;
      setFeedback((previous) => ({
        owner,
        message,
        options,
        shown: !options.announcementOnly,
        sequence: (previous?.sequence ?? 0) + 1,
      }));
    },
    [owner],
  );
  const setActiveRoutes = useCallback((routes: readonly string[]) => {
    activeRoutes.current = routes;
    setFeedback((current) =>
      current?.options.route !== undefined &&
      !routes.includes(current.options.route)
        ? null
        : current,
    );
  }, []);

  const notice = feedback?.owner === owner ? feedback : null;
  useEffect(() => {
    if (!notice || (!notice.shown && !notice.options.announcementOnly)) return;
    const timer = window.setTimeout(() => {
      setFeedback((current) => {
        if (current !== notice) return current;
        return notice.options.announcementOnly
          ? null
          : { ...notice, shown: false };
      });
    }, 2600);
    return () => window.clearTimeout(timer);
  }, [notice]);

  return { notice, report, setActiveRoutes };
}

export function WorkspaceFeedback({
  notice,
}: {
  notice: ReturnType<typeof useWorkspaceFeedback>["notice"];
}) {
  return (
    <div role="status" aria-atomic="true">
      {notice?.options.announcementOnly ? (
        <span key={notice.sequence} className="post-action-announcement">
          {notice.message}
        </span>
      ) : notice ? (
        <FeedbackNotice key={notice.sequence} shown={notice.shown}>
          {notice.options.check && (
            <svg
              className="workspace-feedback-check"
              width="17"
              height="17"
              viewBox="0 0 24 24"
              aria-hidden="true"
              fill="none"
              stroke="currentColor"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M5 12l5 5l10 -10" />
            </svg>
          )}
          <span>{notice.message}</span>
        </FeedbackNotice>
      ) : null}
    </div>
  );
}
