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
} from "react";
import { createPortal } from "react-dom";
import type { EntryLanguage } from "../entry/language.ts";
import { ContextPanelHeader } from "./ContextPanelHeader.tsx";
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
    localLoading: "Загружаем стандартные эмодзи…",
    localProblem: "Не загрузились стандартные эмодзи.",
    noResults: "Эмодзи не найдены.",
    noResultsHelp:
      "Проверьте написание или попробуйте другое имя, например fire или tada.",
    more: "Показать ещё эмодзи",
  },
};

const pageSize = 48;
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

type ServerView = {
  term: string;
  page: number;
  entries: Extract<PickEntry, { kind: "custom" }>[];
  phase: "ready" | "failed" | "disabled";
  hasMore: boolean;
};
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
  const [query, setQuery] = useState("");
  const [composing, setComposing] = useState(false);
  const [activeKey, setActive] = useState<string>();
  const [shown, setShown] = useState(firstStandardPage);
  const [page, setPage] = useState(0);
  const [server, setServer] = useState<ServerView>();
  const [localSearch, setLocalSearch] = useState<StandardSearch | "failed">();
  const term = query.trim().replaceAll(":", "").toLowerCase();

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
    if (composing) return;
    const owner = new AbortController();
    const { signal } = owner;
    const request = term
      ? account.searchCustomEmoji(term, signal)
      : account.readCustomEmojiPage({ page, perPage: pageSize }, signal);
    void request.then(
      (result) => {
        if (signal.aborted) return;
        const received =
          result.kind === "ready"
            ? result.emoji.map(({ id, name }) => ({
                kind: "custom" as const,
                id,
                name,
              }))
            : [];
        setServer((previous) => {
          const earlier =
            page > 0 && previous?.term === term ? previous.entries : [];
          const entries = [
            ...new Map(
              [...earlier, ...received].map((entry) => [entry.id, entry]),
            ).values(),
          ];
          return {
            term,
            page,
            entries,
            phase: result.kind,
            hasMore: !term && received.length === pageSize,
          };
        });
      },
      () => {
        if (!signal.aborted)
          setServer((previous) => ({
            term,
            page,
            entries: previous?.term === term ? previous.entries : [],
            phase: "failed",
            hasMore: false,
          }));
      },
    );
    return () => owner.abort();
  }, [account, term, page, composing]);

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
  const standardEntries = standard
    .slice(0, shown)
    .map(({ primaryName, aliases, glyph }) => ({
      kind: "standard" as const,
      name: primaryName,
      aliases,
      glyph,
    }));
  const custom = server?.term === term && !composing ? server : undefined;
  const remote = custom?.entries ?? [];
  const entries = [...standardEntries, ...remote];
  const selected =
    entries.find((entry) => entryKey(entry) === activeKey) ?? entries[0];
  const waiting = !composing && custom?.page !== page;
  const optionId = (entry: PickEntry) => `${id}-${entryKey(entry)}`;

  function choose(entry: PickEntry) {
    close(entry.kind === "standard" ? entry.glyph : `:${entry.name}:`);
  }
  function move(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229)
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
    const input = event.currentTarget;
    const end =
      input.selectionStart === input.value.length &&
      input.selectionEnd === input.value.length;
    let next = step;
    if (end && event.key === "ArrowRight") next++;
    else if (end && event.key === "ArrowLeft") next--;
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
  function section(title: string, group: PickEntry[]) {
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
              onPointerMove={() => setActive(entryKey(entry))}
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
  function searchFor(value: string) {
    setQuery(value);
    setActive(undefined);
    setPage(0);
    setShown(firstStandardPage);
    if (list.current) list.current.scrollTop = 0;
  }
  return createPortal(
    <dialog
      ref={dialog}
      className="composer-emoji-picker"
      aria-labelledby={`${id}-title`}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      onKeyDown={(event) => {
        if (
          event.key === "Escape" &&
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
          onCompositionEnd={() => setComposing(false)}
          onKeyDown={move}
        />
        {query && (
          <button
            type="button"
            aria-label={text.clear}
            title={text.clear}
            onClick={() => {
              searchFor("");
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
          custom?.phase !== "failed" && (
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
        {waiting && (
          <p className="composer-emoji-state" role="status">
            {text.loading}
          </p>
        )}
        {!waiting && custom?.phase === "failed" && (
          <p className="composer-emoji-state" role="status">
            {text.problem}
          </p>
        )}
        {standard.length > shown && (
          <button
            type="button"
            className="composer-emoji-more"
            onClick={() => setShown(shown + firstStandardPage)}
          >
            {text.more}
          </button>
        )}
        {!waiting && custom?.hasMore && (
          <button
            type="button"
            className="composer-emoji-more"
            onClick={() => setPage(page + 1)}
          >
            {text.custom} · {text.more}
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
