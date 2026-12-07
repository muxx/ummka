import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { FeedbackNotice } from "../controls/FeedbackNotice.tsx";

export const workspaceFeedbackDuration = 2600;

type FeedbackOptions = {
  check?: boolean;
  tone: "error" | "success" | "info";
  announcementOnly?: boolean;
  waitForDialogClose?: boolean;
  route?: string;
};

export type ReportWorkspaceFeedback = (
  message: string,
  options: FeedbackOptions,
) => void;

type FeedbackOwner = { account: { lifetime?: AbortSignal }; teamId: string };
type FeedbackMessage = {
  owner: FeedbackOwner;
  message: string;
  sequence: number;
  options: FeedbackOptions;
  shown: boolean;
};

type FeedbackState = {
  notice: FeedbackMessage | null;
  announcement: FeedbackMessage | null;
};
const emptyFeedback: FeedbackState = { notice: null, announcement: null };

function watchDialogs(update: () => void) {
  const observer = new MutationObserver(update);
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    attributeFilter: ["open"],
  });
  return () => observer.disconnect();
}

const ignoreDialogs = () => () => {};
const hasDialog = () => Boolean(document.querySelector("dialog[open]"));

function useExpiry(
  message: FeedbackMessage | null,
  expire: (message: FeedbackMessage) => void,
) {
  useEffect(() => {
    if (!message?.shown) return;
    const timer = window.setTimeout(
      () => expire(message),
      workspaceFeedbackDuration,
    );
    return () => window.clearTimeout(timer);
  }, [message, expire]);
}

export function useWorkspaceFeedback(
  account: FeedbackOwner["account"],
  teamId: string,
) {
  const owner = useMemo(() => ({ account, teamId }), [account, teamId]);
  const active = useRef<typeof owner | null>(null);
  const activeRoutes = useRef<readonly string[]>([]);
  const [state, setState] = useState(emptyFeedback);
  const notice = state.notice?.owner === owner ? state.notice : null;
  const announcement =
    state.announcement?.owner === owner ? state.announcement : null;
  const expire = useCallback((message: FeedbackMessage) => {
    setState((current) =>
      current.notice === message
        ? { ...current, notice: { ...message, shown: false } }
        : current.announcement === message
          ? { ...current, announcement: null }
          : current,
    );
  }, []);
  const watchesDialogs = Boolean(
    (notice?.shown && notice.options.waitForDialogClose) ||
      (announcement?.shown && announcement.options.waitForDialogClose),
  );
  const dialogOpen = useSyncExternalStore(
    watchesDialogs ? watchDialogs : ignoreDialogs,
    () => watchesDialogs && hasDialog(),
  );
  const visibleNotice =
    dialogOpen && notice?.options.waitForDialogClose ? null : notice;
  const visibleAnnouncement =
    dialogOpen && announcement?.options.waitForDialogClose
      ? null
      : announcement;
  useExpiry(visibleNotice, expire);
  useExpiry(visibleAnnouncement, expire);
  useLayoutEffect(() => {
    active.current = owner;
    const clear = () => setState(emptyFeedback);
    owner.account.lifetime?.addEventListener("abort", clear, { once: true });
    return () => {
      active.current = null;
      owner.account.lifetime?.removeEventListener("abort", clear);
    };
  }, [owner]);

  const report = useCallback<ReportWorkspaceFeedback>(
    (message, options) => {
      if (
        active.current !== owner ||
        owner.account.lifetime?.aborted ||
        (options.route !== undefined &&
          !activeRoutes.current.includes(options.route))
      )
        return;
      setState((current) => {
        const keepError =
          current.notice?.owner === owner &&
          current.notice.shown &&
          current.notice.options.tone === "error" &&
          options.tone !== "error";
        const slot =
          options.announcementOnly || keepError ? "announcement" : "notice";
        return {
          ...current,
          [slot]: {
            owner,
            message,
            sequence: (current[slot]?.sequence ?? 0) + 1,
            options,
            shown: true,
          },
        };
      });
    },
    [owner],
  );
  const setActiveRoutes = useCallback((routes: readonly string[]) => {
    activeRoutes.current = routes;
    const keepActive = (current: FeedbackMessage | null) =>
      current?.options.route !== undefined &&
      !routes.includes(current.options.route)
        ? null
        : current;
    setState((current) => {
      const notice = keepActive(current.notice),
        announcement = keepActive(current.announcement);
      return notice === current.notice && announcement === current.announcement
        ? current
        : { notice, announcement };
    });
  }, []);

  return {
    notice: visibleNotice,
    announcement: visibleAnnouncement,
    report,
    setActiveRoutes,
  };
}

export function WorkspaceFeedback({
  notice,
  announcement,
  hidden,
}: {
  notice: FeedbackMessage | null;
  announcement: FeedbackMessage | null;
  hidden: boolean;
}) {
  return (
    <>
      <div role="status" aria-atomic="true" className="workspace-announcement">
        {!hidden && announcement && (
          <span key={announcement.sequence}>{announcement.message}</span>
        )}
      </div>
      <div role="status" aria-atomic="true">
        {!hidden && notice && (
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
        )}
      </div>
    </>
  );
}
