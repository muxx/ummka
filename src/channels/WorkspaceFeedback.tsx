import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { FeedbackNotice } from "../controls/FeedbackNotice.tsx";

export const workspaceFeedbackDuration = 2600;

type FeedbackOptions = {
  check?: boolean;
  announcementOnly?: boolean;
  route?: string;
};

export type ReportWorkspaceFeedback = (
  message: string,
  options?: FeedbackOptions,
) => void;

type FeedbackOwner = { account: { lifetime?: AbortSignal }; teamId: string };
type FeedbackMessage = {
  owner: FeedbackOwner;
  message: string;
  sequence: number;
  options: FeedbackOptions;
  shown: boolean;
};

function useFeedbackMessage(owner: FeedbackOwner) {
  const [message, setMessage] = useState<FeedbackMessage | null>(null);
  const current = message?.owner === owner ? message : null;
  useEffect(() => {
    if (!current?.shown) return;
    const timer = window.setTimeout(() => {
      setMessage((latest) => {
        if (latest !== current) return latest;
        return current.options.announcementOnly
          ? null
          : { ...current, shown: false };
      });
    }, workspaceFeedbackDuration);
    return () => window.clearTimeout(timer);
  }, [current]);
  return [current, setMessage] as const;
}

export function useWorkspaceFeedback(
  account: FeedbackOwner["account"],
  teamId: string,
) {
  const owner = useMemo(() => ({ account, teamId }), [account, teamId]);
  const active = useRef<typeof owner | null>(null);
  const activeRoutes = useRef<readonly string[]>([]);
  const [notice, setNotice] = useFeedbackMessage(owner);
  const [announcement, setAnnouncement] = useFeedbackMessage(owner);

  useLayoutEffect(() => {
    active.current = owner;
    const clear = () => {
      const clearOwner = (current: FeedbackMessage | null) =>
        current?.owner === owner ? null : current;
      setNotice(clearOwner);
      setAnnouncement(clearOwner);
    };
    owner.account.lifetime?.addEventListener("abort", clear, { once: true });
    return () => {
      active.current = null;
      owner.account.lifetime?.removeEventListener("abort", clear);
    };
  }, [owner, setNotice, setAnnouncement]);

  const report = useCallback<ReportWorkspaceFeedback>(
    (message, options = {}) => {
      if (
        active.current !== owner ||
        owner.account.lifetime?.aborted ||
        (options.route !== undefined &&
          !activeRoutes.current.includes(options.route))
      )
        return;
      const publish = options.announcementOnly ? setAnnouncement : setNotice;
      publish((previous) => ({
        owner,
        message,
        options,
        shown: true,
        sequence: (previous?.sequence ?? 0) + 1,
      }));
    },
    [owner, setNotice, setAnnouncement],
  );
  const setActiveRoutes = useCallback(
    (routes: readonly string[]) => {
      activeRoutes.current = routes;
      const keepActive = (current: FeedbackMessage | null) =>
        current?.options.route !== undefined &&
        !routes.includes(current.options.route)
          ? null
          : current;
      setNotice(keepActive);
      setAnnouncement(keepActive);
    },
    [setNotice, setAnnouncement],
  );

  return { notice, announcement, report, setActiveRoutes };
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
