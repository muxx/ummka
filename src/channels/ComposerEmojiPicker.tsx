import {
  createContext,
  type KeyboardEvent,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import type { EntryLanguage } from "../entry/language.ts";
import { ContextPanelHeader } from "./ContextPanelHeader.tsx";
import { openEmojiPaletteResults } from "./emoji-palette-results.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import "./composer-emoji-picker.css";

export type ComposerEmojiAccount = Pick<
  WorkspaceConnection,
  "readCustomEmojiPage" | "searchCustomEmoji" | "readCustomEmojiImage"
>;
export const ComposerEmojiModal = createContext<
  ((modal: HTMLDialogElement | null) => void) | null
>(null);

const labels = {
  en: {
    title: "Insert emoji",
    close: "Close",
    search: "Find emoji by name",
    clear: "Clear search",
    standard: "Standard",
    custom: "Server emoji",
    results: "Search results",
    loading: "Loading server emoji…",
    problem: "Couldn’t load server emoji.",
    retry: "Retry",
    localLoading: "Loading standard emoji…",
    localProblem: "Couldn’t load standard emoji.",
    noResults: "No emoji found.",
    noResultsHelp:
      "Check the spelling or search for a different name, such as fire or tada.",
    more: "Show more emoji",
  },
  ru: {
    title: "Вставить эмодзи",
    close: "Закрыть",
    search: "Найти эмодзи по имени",
    clear: "Очистить поиск",
    standard: "Стандартные",
    custom: "Загружены на сервер",
    results: "Результаты поиска",
    loading: "Загружаем эмодзи сервера…",
    problem: "Не загрузились эмодзи сервера.",
    retry: "Повторить",
    localLoading: "Загружаем стандартные эмодзи…",
    localProblem: "Не загрузились стандартные эмодзи.",
    noResults: "Эмодзи не найдены.",
    noResultsHelp:
      "Проверьте написание или попробуйте другое имя, например fire или tada.",
    more: "Показать ещё эмодзи",
  },
};

const firstStandardPage = 120;
type PickEntry =
  | {
      kind: "standard";
      name: string;
      aliases: readonly string[];
      glyph: string;
    }
  | { kind: "custom"; id: string; name: string };

function entryKey(entry: PickEntry) {
  return entry.kind === "standard" ? `standard-${entry.name}` : entry.id;
}

function placePicker(modal: HTMLDialogElement, anchor: HTMLElement) {
  const viewport = window.visualViewport;
  const compact = window.matchMedia("(max-width: 740px)").matches;
  const top = viewport?.offsetTop ?? 0;
  const visibleHeight = viewport?.height ?? window.innerHeight;
  modal.style.setProperty("--emoji-viewport-height", `${visibleHeight}px`);
  modal.toggleAttribute("data-compact", compact);
  if (compact) {
    modal.style.removeProperty("left");
    modal.style.top = `${top + visibleHeight - modal.offsetHeight}px`;
    return;
  }
  const bounds = anchor.getBoundingClientRect();
  const width = modal.offsetWidth;
  const height = modal.offsetHeight;
  const above = bounds.top - top - 8;
  const below = top + visibleHeight - bounds.bottom - 8;
  const y =
    above >= height || above > below
      ? bounds.top - height - 4
      : bounds.bottom + 4;
  const x =
    bounds.left + bounds.width / 2 > window.innerWidth / 2
      ? bounds.right - width
      : bounds.left;
  modal.style.left = `${Math.max(8, Math.min(x, window.innerWidth - width - 8))}px`;
  modal.style.top = `${Math.max(top + 8, Math.min(y, top + visibleHeight - height - 8))}px`;
}

function EmojiFace({
  entry,
  account,
}: {
  entry: PickEntry;
  account: ComposerEmojiAccount;
}) {
  if (entry.kind === "standard") return entry.glyph;
  return <ServerEmojiFace account={account} id={entry.id} />;
}

function ServerEmojiFace({
  account,
  id,
}: {
  account: ComposerEmojiAccount;
  id: string;
}) {
  const face = useRef<HTMLSpanElement>(null);
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    const cell = face.current;
    if (!cell) return;
    const owner = new AbortController();
    let objectUrl: string | undefined;
    const visible = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      visible.disconnect();
      void account.readCustomEmojiImage(id, owner.signal).then(
        (result) => {
          if (owner.signal.aborted || result.kind !== "found") return;
          objectUrl = URL.createObjectURL(result.image);
          setUrl(objectUrl);
        },
        () => {},
      );
    });
    visible.observe(cell);
    return () => {
      visible.disconnect();
      owner.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [account, id]);
  return (
    <span className="composer-emoji-image" ref={face}>
      {url && <img alt="" src={url} />}
    </span>
  );
}

const emptySnapshot = () => undefined;
const noSubscription = () => () => {};

type StandardSearch =
  typeof import("../mattermost/standard-emoji.ts").searchStandardEmoji;

export function ComposerEmojiPicker({
  account,
  anchor,
  keyboard,
  language,
  close,
}: {
  account: ComposerEmojiAccount;
  anchor: HTMLButtonElement;
  keyboard: boolean;
  language: EntryLanguage;
  close: (value?: string) => void;
}) {
  const text = labels[language];
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const register = useContext(ComposerEmojiModal);
  const edge = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [term, setTerm] = useState("");
  const [composing, setComposing] = useState(false);
  const [activeKey, setActive] = useState<string>();
  const [shownStandard, setShownStandard] = useState(firstStandardPage);
  const [shownSearch, setShownSearch] = useState(firstStandardPage);
  const browsePosition = useRef<{ top: number; key?: string }>({ top: 0 });
  const restoreScroll = useRef<number>(undefined);
  const pointer = useRef<{ x: number; y: number }>(undefined);
  const [model, setModel] =
    useState<ReturnType<typeof openEmojiPaletteResults>>();
  const results = model?.account === account ? model : undefined;
  const server = useSyncExternalStore(
    results?.subscribe ?? noSubscription,
    results?.getSnapshot ?? emptySnapshot,
  );
  const [localSearch, setLocalSearch] = useState<StandardSearch | "failed">();

  useLayoutEffect(() => {
    const modal = dialog.current;
    if (!modal) return;
    const viewport = window.visualViewport;
    const measure = () => placePicker(modal, anchor);
    register?.(modal);
    modal.showModal();
    measure();
    const target =
      modal.hasAttribute("data-compact") && !keyboard
        ? heading.current
        : search.current;
    target?.focus({ preventScroll: true });
    window.addEventListener("resize", measure);
    viewport?.addEventListener("resize", measure);
    viewport?.addEventListener("scroll", measure);
    return () => {
      modal.close();
      register?.(null);
      window.removeEventListener("resize", measure);
      viewport?.removeEventListener("resize", measure);
      viewport?.removeEventListener("scroll", measure);
    };
  }, [anchor, keyboard, register]);

  useEffect(() => {
    const next = openEmojiPaletteResults(account);
    setModel(next);
    void next.readNext();
    return next.close;
  }, [account]);

  useEffect(() => {
    if (!results) return;
    if (!term) results.clearSearch();
    else if (!composing) void results.search(term);
    return results.cancelSearch;
  }, [results, term, composing]);

  const browseNext =
    !term && !composing && server?.browse.phase === "ready"
      ? server.browse.nextPage
      : null;
  useEffect(() => {
    const marker = edge.current;
    const scroller = list.current;
    if (browseNext === null || !marker || !scroller || !results) return;
    let observing = true;
    const observer = new IntersectionObserver(
      (entries) => {
        if (
          observing &&
          results.getSnapshot().browse.nextPage === browseNext &&
          entries.some((entry) => entry.isIntersecting)
        )
          void results.readNext();
      },
      { root: scroller, rootMargin: "0px 0px 48px" },
    );
    observer.observe(marker);
    return () => {
      observing = false;
      observer.disconnect();
    };
  }, [browseNext, results]);

  useLayoutEffect(() => {
    if (list.current && restoreScroll.current !== undefined) {
      list.current.scrollTop = restoreScroll.current;
      restoreScroll.current = undefined;
    }
  });

  useEffect(() => {
    let live = true;
    void import("../mattermost/standard-emoji.ts").then(
      ({ searchStandardEmoji }) => {
        if (live) setLocalSearch(() => searchStandardEmoji);
      },
      () => {
        if (live) setLocalSearch("failed");
      },
    );
    return () => {
      live = false;
    };
  }, []);
  const standard = useMemo(
    () => (typeof localSearch === "function" ? localSearch(term) : []),
    [localSearch, term],
  );
  const shown = term ? shownSearch : shownStandard;
  const standardEntries = standard
    .slice(0, shown)
    .map(({ primaryName, aliases, glyph }) => ({
      kind: "standard" as const,
      name: primaryName,
      aliases,
      glyph,
    }));
  const custom = term
    ? server?.search.term === term && !composing
      ? server.search
      : undefined
    : server?.browse;
  const remote = custom?.entries ?? [];
  const entries = [...standardEntries, ...remote];
  const selected =
    entries.find((entry) => entryKey(entry) === activeKey) ?? entries[0];
  const waiting =
    (!term || !composing) &&
    (!custom || custom.phase === "idle" || custom.phase === "loading");
  const failed = custom?.phase === "failed";
  // Keep this space after the terminal page so an empty response cannot
  // shorten the scroller or move the visible rows.
  const hasBrowseEnd = !term && (waiting || failed || remote.length > 0);
  const optionId = (entry: PickEntry) => `${id}-${entryKey(entry)}`;

  function choose(entry: PickEntry) {
    close(entry.kind === "standard" ? entry.glyph : `:${entry.name}:`);
  }
  function move(event: KeyboardEvent<HTMLInputElement>) {
    if (
      composing ||
      event.nativeEvent.isComposing ||
      event.nativeEvent.keyCode === 229
    )
      return;
    if (event.key === "Enter") {
      event.preventDefault();
      if (selected) choose(selected);
      return;
    }
    if (!selected) return;
    const options = [
      ...(list.current?.querySelectorAll<HTMLElement>('[role="option"]') ?? []),
    ];
    const step = entries.indexOf(selected);
    const browse = !event.currentTarget.value;
    let next = step;
    if (browse && event.key === "ArrowRight") next++;
    else if (browse && event.key === "ArrowLeft") next--;
    else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const from = options[step]?.getBoundingClientRect();
      if (!from) return;
      const down = event.key === "ArrowDown";
      const center = (from.left + from.right) / 2;
      const candidates = options
        .map((option, index) => ({
          index,
          box: option.getBoundingClientRect(),
        }))
        .filter(({ box }) =>
          down ? box.top >= from.bottom - 2 : box.bottom <= from.top + 2,
        )
        .sort(
          (a, b) =>
            Math.abs(a.box.top - from.top) - Math.abs(b.box.top - from.top) ||
            Math.abs((a.box.left + a.box.right) / 2 - center) -
              Math.abs((b.box.left + b.box.right) / 2 - center),
        );
      next = candidates[0]?.index ?? step;
    } else return;
    event.preventDefault();
    next = Math.min(entries.length - 1, Math.max(0, next));
    setActive(entryKey(entries[next]));
    options[next]?.scrollIntoView({ block: "nearest" });
  }
  function section(title: string, group: readonly PickEntry[]) {
    if (!group.length) return null;
    return (
      // biome-ignore lint/a11y/useSemanticElements: Groups options inside the listbox.
      <div role="group" aria-label={title} className="composer-emoji-group">
        <div className="composer-emoji-group__title" aria-hidden="true">
          {title}
        </div>
        <div
          className="composer-emoji-options"
          data-search={Boolean(term) || undefined}
        >
          {group.map((entry) => (
            <button
              type="button"
              id={optionId(entry)}
              key={entryKey(entry)}
              role="option"
              tabIndex={-1}
              aria-label={entry.name}
              aria-selected={selected === entry}
              onPointerDown={(event) => event.preventDefault()}
              onPointerMove={({ clientX, clientY }) => {
                // Scrolling can put a different tile under a stationary mouse.
                if (
                  pointer.current?.x === clientX &&
                  pointer.current.y === clientY
                )
                  return;
                pointer.current = { x: clientX, y: clientY };
                setActive(entryKey(entry));
              }}
              onClick={() => choose(entry)}
            >
              <span className="composer-emoji-face" aria-hidden="true">
                <EmojiFace entry={entry} account={account} />
              </span>
              {term && (
                <span className="composer-emoji-names">
                  <strong>:{entry.name}:</strong>{" "}
                  {entry.kind === "standard" && entry.aliases.length > 0 && (
                    <small>
                      {entry.aliases.map((alias) => `:${alias}:`).join(" ")}
                    </small>
                  )}
                </span>
              )}
            </button>
          ))}
        </div>
      </div>
    );
  }
  function searchFor(value: string, commit = !composing) {
    setQuery(value);
    if (!commit) return;
    const next = value.trim().replaceAll(":", "").toLowerCase();
    if (next === term) return;
    if (!term) {
      browsePosition.current = {
        top: list.current?.scrollTop ?? 0,
        key: activeKey,
      };
    }
    setActive(next ? undefined : browsePosition.current.key);
    restoreScroll.current = next ? 0 : browsePosition.current.top;
    setShownSearch(firstStandardPage);
    setTerm(next);
  }
  return createPortal(
    <dialog
      ref={dialog}
      className="composer-emoji-picker"
      aria-labelledby={`${id}-title`}
      onCancel={(event) => {
        event.preventDefault();
        if (!composing) close();
      }}
      onKeyDown={(event) => {
        if (
          event.key === "Escape" &&
          !composing &&
          !event.nativeEvent.isComposing &&
          event.nativeEvent.keyCode !== 229
        ) {
          event.preventDefault();
          event.stopPropagation();
          close();
        }
      }}
      onClick={(event) => {
        if (event.currentTarget !== event.target) return;
        const { left, right, top, bottom } =
          event.currentTarget.getBoundingClientRect();
        if (
          event.clientX < left ||
          event.clientX > right ||
          event.clientY < top ||
          event.clientY > bottom
        )
          close();
      }}
    >
      <ContextPanelHeader
        id={`${id}-title`}
        title={text.title}
        dialog
        heading={heading}
        close={{ label: text.close, run: () => close(), compact: true }}
      />
      <div className="composer-emoji-search">
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          width="16"
          height="16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinecap="round"
        >
          <circle cx="10.5" cy="10.5" r="6.5" />
          <path d="m16 16 4 4" />
        </svg>
        <input
          ref={search}
          role="combobox"
          aria-label={text.search}
          aria-autocomplete="list"
          aria-controls={`${id}-options`}
          aria-expanded="true"
          aria-activedescendant={selected && optionId(selected)}
          autoComplete="off"
          spellCheck={false}
          placeholder={text.search}
          value={query}
          onChange={(event) => searchFor(event.currentTarget.value)}
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={(event) => {
            setComposing(false);
            searchFor(event.currentTarget.value, true);
          }}
          onKeyDown={move}
        />
        {query && (
          <button
            type="button"
            aria-label={text.clear}
            title={text.clear}
            onClick={() => {
              searchFor("", true);
              search.current?.focus({ preventScroll: true });
            }}
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              width="16"
              height="16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
            >
              <path d="m6 6 12 12m0-12-12 12" />
            </svg>
          </button>
        )}
      </div>
      <div className="composer-emoji-scroll" ref={list}>
        <div
          id={`${id}-options`}
          role="listbox"
          aria-label={term ? text.results : text.title}
        >
          {term ? (
            section(text.results, entries)
          ) : (
            <>
              {section(text.standard, standardEntries)}
              {section(text.custom, remote)}
            </>
          )}
        </div>
        {!entries.length &&
          !waiting &&
          localSearch &&
          localSearch !== "failed" &&
          !failed && (
            <div className="composer-emoji-empty" role="status">
              <strong>{text.noResults}</strong>
              <p>{text.noResultsHelp}</p>
            </div>
          )}
        {(!localSearch || localSearch === "failed") && (
          <p className="composer-emoji-state" role="status">
            {localSearch === "failed" ? text.localProblem : text.localLoading}
          </p>
        )}
        {hasBrowseEnd && (
          <div ref={edge} className="composer-emoji-pagination">
            {waiting && (
              <p className="composer-emoji-state" role="status">
                {text.loading}
              </p>
            )}
            {failed && (
              <>
                <p className="composer-emoji-state" role="status">
                  {text.problem}
                </p>
                <button
                  type="button"
                  className="composer-emoji-more"
                  onClick={() => {
                    search.current?.focus({ preventScroll: true });
                    void results?.readNext({ retry: true });
                  }}
                >
                  {text.retry}
                </button>
              </>
            )}
          </div>
        )}
        {term && (waiting || failed) && (
          <p className="composer-emoji-state" role="status">
            {waiting ? text.loading : text.problem}
          </p>
        )}
        {standard.length > shown && (
          <button
            type="button"
            className="composer-emoji-more"
            onClick={() => {
              const setShown = term ? setShownSearch : setShownStandard;
              setShown((previous) => previous + firstStandardPage);
            }}
          >
            {text.more}
          </button>
        )}
      </div>
      <div aria-hidden="true" className="composer-emoji-preview">
        {selected && (
          <>
            <span className="composer-emoji-face">
              <EmojiFace
                key={entryKey(selected)}
                entry={selected}
                account={account}
              />
            </span>
            <div>
              <strong>:{selected.name}:</strong>
              <small>
                {selected.kind === "standard" && selected.aliases.length
                  ? selected.aliases.map((alias) => `:${alias}:`).join(" ")
                  : selected.kind === "custom"
                    ? text.custom
                    : text.standard}
              </small>
            </div>
          </>
        )}
      </div>
    </dialog>,
    document.body,
  );
}
