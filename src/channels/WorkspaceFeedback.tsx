import {
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  FeedbackNotice,
  useFeedbackDeferral,
} from "../controls/FeedbackNotice.tsx";
import { openDialog, watchDialogs } from "../controls/open-dialog.ts";
import { AccountDisplayLanguage } from "../entry/account-display-language.ts";
import { accountLanguageLabel, type EntryLanguage } from "../entry/language.ts";

export const workspaceFeedbackDuration = 2600;

type FeedbackOptions = {
  check?: boolean;
  tone: "error" | "success" | "info";
  announcementOnly?: boolean;
  scope?: "account";
  key?: string;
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
  shownInline?: boolean;
};

type FeedbackState = {
  notice: FeedbackMessage | null;
  announcement: FeedbackMessage | null;
};
const emptyFeedback: FeedbackState = { notice: null, announcement: null };

function createAccountNotice(lifetime?: AbortSignal) {
  let current: FeedbackMessage | null = null;
  let afterError: FeedbackMessage | null = null;
  const listeners = new Set<() => void>();
  function publish(value: FeedbackMessage | null) {
    if (
      current?.shown &&
      current.options.tone === "error" &&
      value?.shown &&
      value.options.tone !== "error"
    ) {
      afterError = value;
      return;
    }
    if (!value) afterError = null;
    current = value;
    for (const listener of listeners) listener();
  }
  lifetime?.addEventListener("abort", () => publish(null), { once: true });
  return {
    get: () => current,
    publish,
    expire(value: FeedbackMessage) {
      if (value !== current || !value.shown) return;
      const next = afterError;
      afterError = null;
      current = null;
      publish(next ?? { ...value, shown: false });
    },
    markInline(value: FeedbackMessage) {
      if (value === current && !value.shownInline)
        publish({ ...value, shownInline: true });
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

const accountNotices = new WeakMap<
  object,
  ReturnType<typeof createAccountNotice>
>();
function noticeFor(account: FeedbackOwner["account"]) {
  const key = account.lifetime ?? account;
  let notice = accountNotices.get(key);
  if (!notice) {
    notice = createAccountNotice(account.lifetime);
    accountNotices.set(key, notice);
  }
  return notice;
}
let nextSequence = 0;

const ignoreDialogs = () => () => {};
const emptyNotice = () => null;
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

type PreferenceResult = {
  key: string;
  title: string;
  expires?: number;
};

export function useSettingsResults(
  dialog: RefObject<HTMLDialogElement | null>,
  language: EntryLanguage,
) {
  const [results, setResults] = useState<PreferenceResult[]>([]);
  const saved = useCallback((key: string, title: string) => {
    setResults((previous) => [
      ...previous.filter((item) => item.key !== key),
      { key, title },
    ]);
  }, []);
  const activeDialog = useSyncExternalStore(watchDialogs, openDialog);
  useEffect(() => {
    if (!dialog.current || activeDialog !== dialog.current) return;
    if (results.some((item) => !item.expires)) {
      const expires = Date.now() + workspaceFeedbackDuration;
      setResults((items) =>
        items.map((item) => (item.expires ? item : { ...item, expires })),
      );
    }
  }, [activeDialog, dialog, results]);
  const firstExpiry = results[0]?.expires;
  useEffect(() => {
    if (firstExpiry === undefined) return;
    const timer = window.setTimeout(
      () =>
        setResults((current) =>
          current.filter((item) => !item.expires || item.expires > firstExpiry),
        ),
      Math.max(0, firstExpiry - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [firstExpiry]);
  return {
    saved,
    activeDialog,
    announcements: (
      <div
        className="workspace-announcement"
        role="status"
        aria-live="polite"
        aria-atomic="false"
        aria-relevant="additions"
      >
        {results.map(
          (item) =>
            item.expires && (
              <span key={item.key + item.expires}>
                {language === "ru"
                  ? `Сохранена настройка «${item.title}».`
                  : `Saved “${item.title}”.`}
              </span>
            ),
        )}
      </div>
    ),
  };
}

export function reportSettingsError(
  report: ReportWorkspaceFeedback,
  language: EntryLanguage,
) {
  report(
    language === "ru"
      ? "Не удалось сохранить настройки."
      : "Couldn’t save settings.",
    {
      key: "settingsSave",
      scope: "account",
      tone: "error",
    },
  );
}

export function SettingsSaveError({
  account,
  dialog,
}: {
  account: FeedbackOwner["account"];
  dialog: RefObject<HTMLDialogElement | null>;
}) {
  const shared = useMemo(() => noticeFor(account), [account]);
  const current = useSyncExternalStore(shared.subscribe, shared.get);
  const pending =
    current?.shown && current.options.key === "settingsSave" ? current : null;
  const active = useSyncExternalStore(
    pending ? watchDialogs : ignoreDialogs,
    pending ? openDialog : emptyNotice,
  );
  const message = active !== null && active === dialog.current ? pending : null;
  useLayoutEffect(() => {
    if (message) shared.markInline(message);
  }, [message, shared]);
  useLayoutEffect(
    () => () => {
      const last = shared.get();
      if (last?.shownInline && last.options.key === "settingsSave")
        shared.expire(last);
    },
    [shared],
  );
  // Keep the alert node in the inert parent. Only time in the active dialog counts.
  const remaining = useRef({ sequence: 0, ms: 0 });
  useEffect(() => {
    if (!message) return;
    if (remaining.current.sequence !== message.sequence)
      remaining.current = {
        sequence: message.sequence,
        ms: workspaceFeedbackDuration,
      };
    const budget = remaining.current;
    const start = performance.now();
    const timer = window.setTimeout(() => shared.expire(message), budget.ms);
    return () => {
      window.clearTimeout(timer);
      budget.ms -= performance.now() - start;
    };
  }, [message, shared]);
  const shown = pending?.shownInline ? pending : message;
  return (
    shown && (
      <FeedbackNotice inDialog key={shown.sequence} tone="error" role="alert">
        {shown.message}
      </FeedbackNotice>
    )
  );
}

export function useWorkspaceFeedback(
  account: FeedbackOwner["account"],
  teamId: string,
  hidden = false,
  language?: EntryLanguage,
) {
  const { result: languageResult, takeResult } =
    useContext(AccountDisplayLanguage) ?? {};
  const owner = useMemo(() => ({ account, teamId }), [account, teamId]);
  const active = useRef<typeof owner | null>(null);
  const shared = useMemo(() => noticeFor(account), [account]);
  const storedNotice = useSyncExternalStore(shared.subscribe, shared.get);
  const accountNotice = storedNotice?.shownInline ? null : storedNotice;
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
  const dialogOpen = useSyncExternalStore(
    accountNotice?.shown || languageResult?.confirmed
      ? watchDialogs
      : ignoreDialogs,
    hasDialog,
  );
  const showAccount =
    accountNotice?.shown &&
    !hidden &&
    !dialogOpen &&
    !(notice?.shown && notice.options.tone === "error");
  const visibleAccount = useRef<FeedbackMessage | null>(null);
  useLayoutEffect(() => {
    visibleAccount.current = showAccount ? accountNotice : null;
  }, [showAccount, accountNotice]);
  const deferred = useFeedbackDeferral();
  useExpiry(deferred ? null : notice, expire);
  useExpiry(announcement, expire);
  useExpiry(!deferred && showAccount ? accountNotice : null, shared.expire);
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
      if (owner.account.lifetime?.aborted) return;
      const next = {
        owner,
        message,
        sequence: ++nextSequence,
        options,
        shown: true,
      };
      if (options.scope === "account") {
        shared.publish(next);
        return;
      }
      if (
        active.current !== owner ||
        (options.route !== undefined &&
          !activeRoutes.current.includes(options.route))
      )
        return;
      // A newer confirmation may replace an already visible account notice.
      // An error takes priority temporarily and the status result resumes after it.
      const accountError = visibleAccount.current?.options.tone === "error";
      if (
        !options.announcementOnly &&
        options.tone !== "error" &&
        visibleAccount.current &&
        !accountError
      )
        shared.expire(visibleAccount.current);
      setState((current) => {
        const notice =
          options.key !== undefined &&
          current.notice?.owner === owner &&
          current.notice.options.route === options.route &&
          current.notice.options.key === options.key
            ? null
            : current.notice;
        const keepError =
          options.tone !== "error" &&
          (accountError ||
            (notice?.owner === owner &&
              notice.shown &&
              notice.options.tone === "error"));
        const slot =
          options.announcementOnly || keepError ? "announcement" : "notice";
        return { ...current, notice, [slot]: next };
      });
    },
    [owner, shared],
  );
  useEffect(() => {
    if (!languageResult || !language || account.lifetime?.aborted) return;
    if (languageResult.confirmed && dialogOpen) return;
    const result = takeResult?.();
    if (!result) return;
    if (!result.confirmed) {
      reportSettingsError(report, language);
    } else {
      const name = accountLanguageLabel[result.locale];
      report(
        result.locale === "ru"
          ? `Сохранена настройка «${name}».`
          : `Saved “${name}”.`,
        {
          announcementOnly: true,
          tone: "success",
        },
      );
    }
  }, [account, language, languageResult, report, takeResult, dialogOpen]);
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
    notice: hidden
      ? null
      : showAccount
        ? accountNotice
        : dialogOpen && !notice?.shown
          ? null
          : (notice ?? accountNotice),
    announcement: hidden ? null : announcement,
    deferred,
    report,
    setActiveRoutes,
  };
}

export function WorkspaceFeedback({
  notice,
  announcement,
}: {
  notice: FeedbackMessage | null;
  announcement: FeedbackMessage | null;
}) {
  return (
    <>
      <div role="status" aria-atomic="true" className="workspace-announcement">
        {announcement && (
          <span key={announcement.sequence}>{announcement.message}</span>
        )}
      </div>
      <div role="status" aria-atomic="true">
        {notice && (
          <FeedbackNotice
            key={notice.sequence}
            shown={notice.shown}
            tone={notice.options.tone}
          >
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
