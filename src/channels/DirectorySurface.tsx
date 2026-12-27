import {
  type ComponentProps,
  type RefObject,
  useId,
  useLayoutEffect,
} from "react";
import { guardButtonActivation } from "../controls/button-activation.ts";
import type { EntryLanguage } from "../entry/language.ts";
import {
  useChannelFieldLabel,
  useCompactChannelField,
} from "./ChannelFieldText.tsx";
import { DirectoryChannelIcon } from "./DirectoryChannelIcon.tsx";
import { ListRefresh } from "./ListLoading.tsx";
import { PublishedCompactText } from "./PublishedCompactText.tsx";
import "./channel-directory.css";

export type DirectoryProgress = {
  tab: "joined" | "available";
  refreshing: boolean;
};

export function useDirectoryProgress(
  report: (progress: DirectoryProgress | null) => void,
  tab: DirectoryProgress["tab"],
  visible: boolean,
  refreshing: boolean,
) {
  useLayoutEffect(() => {
    if (!visible) return;
    report({ tab, refreshing });
    return () => report(null);
  }, [report, tab, visible, refreshing]);
}

export const directoryCopy = {
  en: {
    title: "Directory",
    joined: "My channels",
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
    find: "Найти канал",
    public: "Открытый канал",
    private: "Закрытый канал",
    archived: "В архиве",
    noMatches: "Совпадений нет",
    changeQuery: "Измените запрос.",
    changeQueryOrTab: "Измените запрос или вкладку.",
  },
} as const;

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
}: {
  language: EntryLanguage;
  progress: DirectoryProgress | null;
  id: string;
  heading: RefObject<HTMLHeadingElement | null>;
  title: string;
  teamName: string;
}) {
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
          data-tooltip={teamName}
          data-tooltip-overflow=""
        >
          {teamName}
        </p>
      </div>
      <ListRefresh
        key={progress?.tab}
        language={language}
        active={!!progress?.refreshing}
      />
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
