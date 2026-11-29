import type { ReactNode } from "react";
import type { EntryLanguage } from "../entry/language.ts";
import type {
  ResultSource,
  useResultBrowser,
} from "../entry/use-result-browser.ts";
import { CollectionResultSteps } from "./CollectionResultSteps.tsx";
import { collectionCopy } from "./collection-copy.ts";
import { CollectionMark } from "./PostCollectionPane.tsx";
import { searchCopy } from "./search-copy.ts";

type Position = NonNullable<ReturnType<typeof useResultBrowser>["position"]>;
type Attempt = ReturnType<typeof useResultBrowser>["attempt"];

export function ResultTraversalBar({
  source,
  position,
  language,
  team,
  attempt,
  blocked,
  open,
  back,
  end,
  children,
}: {
  source: ResultSource;
  position: Position;
  language: EntryLanguage;
  team: string;
  attempt: Attempt;
  blocked: boolean;
  open: (delta: -1 | 1, control: HTMLElement, fromButton: boolean) => void;
  back: (control: HTMLButtonElement) => void;
  end: (control: HTMLButtonElement) => void;
  children?: ReactNode;
}) {
  const collection = collectionCopy[language];
  const search = searchCopy[language];
  const searching = source.kind === "search";
  const pins = source.kind === "pins";
  const query = searching ? `«${source.query.terms}»` : "";
  const tab = searching && source.tab === "files" ? search.files : search.posts;
  const scope = searching && source.query.scope;
  const scopeName = scope ? scope.displayName || scope.name : search.all;
  const name = searching
    ? `${query}${source.tab === "files" ? ` · ${tab}` : ""}`
    : pins
      ? [language === "ru" ? "Закреплённые" : collection.pins, source.title]
          .filter(Boolean)
          .join(" · ")
      : collection.saved;
  return (
    <CollectionResultSteps
      name={name}
      icon={
        searching ? (
          <SearchMark />
        ) : (
          <CollectionMark kind={pins ? "pins" : "all"} />
        )
      }
      search={
        searching
          ? {
              query,
              tab,
              team,
              attempt,
              backName:
                language === "ru"
                  ? `${search.back} ${query}: ${tab.toLowerCase()}, ${scope ? scopeName : scopeName.toLowerCase()}`
                  : `${search.back} for ${query}: ${tab.toLowerCase()}, ${scope ? scopeName : scopeName.toLowerCase()}`,
            }
          : undefined
      }
      language={language}
      backLabel={
        searching
          ? search.back
          : pins
            ? collection.pinsBack
            : collection.savedBack
      }
      steps={{
        rowId: position.rowId,
        index: position.number - 1,
        count: position.count,
        partial: position.partial,
        pending: position.pending,
        open,
      }}
      blocked={blocked}
      back={back}
      end={end}
    >
      {children}
    </CollectionResultSteps>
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
      strokeWidth="1.7"
      strokeLinecap="round"
    >
      <circle cx="10" cy="10" r="6.5" />
      <path d="m15 15 5 5" />
    </svg>
  );
}
