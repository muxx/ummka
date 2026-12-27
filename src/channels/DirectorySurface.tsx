import {
  type ComponentProps,
  type RefObject,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { guardButtonActivation } from "../controls/button-activation.ts";
import type { EntryLanguage } from "../entry/language.ts";
import {
  useChannelFieldLabel,
  useCompactChannelField,
} from "./ChannelFieldText.tsx";
import { DirectoryChannelIcon } from "./DirectoryChannelIcon.tsx";
import { ListRefresh } from "./ListLoading.tsx";
import { PanelRetry, PanelState } from "./PanelState.tsx";
import { PublishedCompactText } from "./PublishedCompactText.tsx";
import { useRefreshStatus } from "./RefreshStatus.tsx";
import { useRefreshVisibility } from "./use-delayed-visibility.ts";
import { workspaceCopy } from "./workspace-copy.ts";
import type { WorkspaceRead } from "./workspace-data.ts";
import "./channel-directory.css";

export type DirectoryProgress = {
  tab: "joined" | "available";
  refreshing: boolean;
  issue?: "storage" | "network" | "offline";
  available?: {
    query: string;
    retry: (keyboard: boolean) => void;
    restoreFocus: () => void;
    blocked: boolean;
    manualRefresh: boolean;
    label: string;
  };
};

export function useDirectoryProgress(
  report: (progress: DirectoryProgress | null) => void,
  tab: DirectoryProgress["tab"],
  visible: boolean,
  refreshing: boolean,
  issue?: DirectoryProgress["issue"],
  available?: DirectoryProgress["available"],
) {
  useLayoutEffect(() => {
    if (!visible) return;
    report({ tab, refreshing, issue, available });
    return () => report(null);
  }, [report, tab, visible, refreshing, issue, available]);
}

export const directoryCopy = {
  en: {
    title: "Directory",
    joined: "My channels",
    storageError: "Couldn’t read channels on this device",
    refreshError: "Couldn’t update channels",
    offline: "Offline",
    previousList: "Showing the previous list.",
    retryUpdate: "Retry channel update",
    find: "Find a channel",
    public: "Public channel",
    private: "Private channel",
    archived: "Archived",
    noMatches: "No matching channels",
    changeQuery: "Change your search.",
    changeQueryOrTab: "Change your search or switch tabs.",
  },
  ru: {
    title: "Каталог",
    joined: "Мои каналы",
    storageError: "Не удалось прочитать каналы с устройства",
    refreshError: "Не удалось обновить каналы",
    offline: "Без сети",
    previousList: "Показан прежний список.",
    retryUpdate: "Повторить обновление каналов",
    find: "Найти канал",
    public: "Открытый канал",
    private: "Закрытый канал",
    archived: "В архиве",
    noMatches: "Совпадений нет",
    changeQuery: "Измените запрос.",
    changeQueryOrTab: "Измените запрос или вкладку.",
  },
} as const;

// Both tabs need a membership snapshot before they can classify channels.
export function DirectoryMembershipState({
  status,
  language,
  region,
  retry,
}: {
  status: WorkspaceRead<unknown>["status"];
  language: EntryLanguage;
  region: RefObject<HTMLElement | null>;
  retry: () => void;
}) {
  const text = workspaceCopy[language];
  const button = useRef<HTMLButtonElement>(null);
  const restore = useRef(false);
  useLayoutEffect(() => {
    if (!restore.current || status === "loading" || status === "refreshing")
      return;
    restore.current = false;
    if (document.activeElement === region.current)
      button.current?.focus({ preventScroll: true });
  }, [status, region]);
  if (status === "offline")
    return (
      <PanelState
        variant="offline"
        role="status"
        title={text.offlineEmpty}
        message={text.noCache}
      />
    );
  if (status !== "network" && status !== "storage" && status !== "ready")
    return null;
  return (
    <PanelState
      variant="error"
      role="alert"
      message={status === "ready" ? text.noCache : text[status]}
      action={
        <PanelRetry
          ref={button}
          onKeyDown={(event) => guardButtonActivation(event)}
          onClick={(event) => {
            restore.current = document.activeElement === event.currentTarget;
            if (restore.current) region.current?.focus({ preventScroll: true });
            retry();
          }}
        >
          {text.retry}
        </PanelRetry>
      }
    />
  );
}

export function DirectoryChannelRow({
  id,
  title,
  name,
  purpose,
  fallback,
  kind,
  meta,
  onClick,
}: {
  id: string;
  title: string;
  name: string;
  purpose?: string;
  fallback: string;
  kind: ComponentProps<typeof DirectoryChannelIcon>["kind"];
  meta?: string;
  onClick: ComponentProps<"button">["onClick"];
}) {
  const description = useId();
  const content = useCompactChannelField(purpose);
  const { ref, label } = useChannelFieldLabel(content);
  return (
    <li>
      <button
        type="button"
        className="directory-channel"
        data-directory-id={id}
        aria-label={name}
        aria-describedby={content ? description : undefined}
        data-tooltip={label || undefined}
        data-tooltip-overflow=".directory-channel-info > span"
        onKeyDown={(event) => guardButtonActivation(event)}
        onClick={onClick}
      >
        <DirectoryChannelIcon kind={kind} />
        <span className="directory-channel-info">
          <strong>{title}</strong>
          <span id={description} ref={ref}>
            {content ? <PublishedCompactText content={content} /> : fallback}
          </span>
        </span>
        {meta && <span className="directory-channel-meta">{meta}</span>}
      </button>
    </li>
  );
}

// Tabler glyphs shared with the interactive directory prototype.
function DirectoryCompass({ size = 16 }: { size?: number }) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M8 16l2 -6l6 -2l-2 6l-6 2 M3 12a9 9 0 1 0 18 0a9 9 0 1 0 -18 0 M12 3v2 M12 19v2 M3 12h2 M19 12h2" />
    </svg>
  );
}

export function DirectoryHeading({
  id,
  heading,
  title,
  teamName,
  language,
  progress,
  retryJoined,
  online,
}: {
  language: EntryLanguage;
  progress: DirectoryProgress | null;
  retryJoined: () => void;
  online: boolean;
  id: string;
  heading: RefObject<HTMLHeadingElement | null>;
  title: string;
  teamName: string;
}) {
  const text = directoryCopy[language];
  const [manual, setManual] = useState(false);
  const retrying = manual && progress?.tab === "joined" && progress.refreshing;
  useLayoutEffect(() => {
    if (!retrying) setManual(false);
  }, [retrying]);
  const available = progress?.available;
  const background = useRefreshVisibility(
    !!available && !!progress?.refreshing && !available.manualRefresh,
  );
  const storage = progress?.issue === "storage";
  const offline = progress?.issue === "offline";
  const detail = offline ? `${text.offline} · ${teamName}` : teamName;
  const header = useRefreshStatus(
    storage || progress?.issue === "network" || retrying
      ? {
          viewport: heading,
          storage,
          busy:
            retrying ||
            background ||
            (!!available?.manualRefresh && !!progress?.refreshing),
          scope: available?.query,
          blocked: available?.blocked,
          restoreFocus: available?.restoreFocus,
          retry:
            available?.retry ??
            (() => {
              setManual(true);
              retryJoined();
            }),
        }
      : undefined,
    language,
    !!progress,
    {
      reason: storage ? text.storageError : text.refreshError,
      detail: text.previousList,
      retryLabel: available?.label ?? text.retryUpdate,
    },
    "collection",
  );
  return (
    <>
      <div className="directory-heading panel-heading">
        <div>
          <DirectoryCompass size={21} />
          <h1
            className="panel-heading__title"
            id={id}
            ref={heading}
            tabIndex={-1}
          >
            {title}
          </h1>
        </div>
        <p
          className="panel-heading__detail"
          data-tooltip={detail}
          data-tooltip-overflow=""
        >
          {detail}
        </p>
      </div>
      <span className="list-announcement" role="status">
        {offline ? text.offline : header.announcement}
      </span>
      {header.indicator ?? (
        <ListRefresh
          key={progress?.tab}
          language={language}
          active={online && !!progress?.refreshing}
        />
      )}
    </>
  );
}

function SearchMark() {
  return (
    <svg
      aria-hidden="true"
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M3 10a7 7 0 1 0 14 0a7 7 0 1 0 -14 0 M21 21l-6 -6" />
    </svg>
  );
}

export function DirectorySearch({
  language,
  ...input
}: Pick<ComponentProps<"input">, "ref" | "value" | "onChange" | "disabled"> & {
  language: EntryLanguage;
}) {
  const label = directoryCopy[language].find;
  return (
    <div className="directory-search">
      <SearchMark />
      <input
        {...input}
        className="directory-filter panel-text--body"
        type="search"
        aria-label={label}
        placeholder={label}
      />
    </div>
  );
}
