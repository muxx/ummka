import {
  type KeyboardEvent,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { EntryLanguage } from "../entry/language.ts";
import {
  type GifResult,
  readGifPage,
  readGifPreview,
} from "../mattermost/giphy.ts";
import { EmojiPaletteDialog } from "./EmojiPaletteDialog.tsx";
import { PageEdge } from "./PageEdge.tsx";
import { PanelRetry, PanelState } from "./PanelState.tsx";
import "./composer-gif-picker.css";

const labels = {
  en: {
    title: "Insert GIF",
    close: "Close",
    search: "Search for GIFs",
    placeholder: "Search GIPHY",
    clear: "Clear search",
    results: "GIFs",
    untitled: "GIF",
    loading: "Loading GIFs…",
    more: "Loading more GIFs…",
    failed: "Couldn’t load GIFs",
    moreFailed: "Couldn’t load more GIFs.",
    retry: "Retry",
    offline: "GIFs can’t load offline",
    offlineHelp: "They will load when the connection returns.",
    empty: "No GIFs found",
    emptyFor: (term: string) => `Nothing matches “${term}”. Try another word.`,
    attribution: "Powered by GIPHY",
  },
  ru: {
    title: "Вставить GIF",
    close: "Закрыть",
    search: "Поиск GIF",
    placeholder: "Искать в GIPHY",
    clear: "Очистить поиск",
    results: "GIF",
    untitled: "GIF",
    loading: "Загружаем GIF…",
    more: "Загружаем ещё GIF…",
    failed: "Не загрузились GIF",
    moreFailed: "Не загрузились следующие GIF.",
    retry: "Повторить",
    offline: "Без сети GIF не загрузить",
    offlineHelp: "Они загрузятся, когда появится связь.",
    empty: "GIF не найдены",
    emptyFor: (term: string) =>
      `По запросу «${term}» ничего нет. Попробуйте другое слово.`,
    attribution: "Powered by GIPHY",
  },
};

// The official picker debounces through the GIPHY grid. Wait for a pause in typing.
const searchDelay = 300;
const pageMargin = 240;

/** Mattermost's picker removes one leading and one trailing colon. */
function gifFilter(value: string) {
  return value.replace(/^:|:$/g, "");
}

/** The official Markdown image, with a title that cannot end the alt text. */
function gifMarkdown(gif: GifResult) {
  const title = gif.title
    .replace(/[\\[\]]/g, "\\$&")
    .replace(/\s+/gu, " ")
    .trim();
  return `![${title}](${gif.url})`;
}

const reducedMotion = "(prefers-reduced-motion: reduce)";
function subscribeMotion(change: () => void) {
  const query = window.matchMedia?.(reducedMotion);
  query?.addEventListener("change", change);
  return () => query?.removeEventListener("change", change);
}
function prefersStill() {
  return window.matchMedia?.(reducedMotion).matches ?? false;
}

function GifTile({
  gif,
  still,
  label,
  active,
  ref,
  choose,
  focus,
}: {
  gif: GifResult;
  still: boolean;
  label: string;
  active: boolean;
  ref: (node: HTMLButtonElement | null) => void;
  choose: () => void;
  focus: () => void;
}) {
  const source = (still && gif.preview.still) || gif.preview.url;
  const [image, setImage] = useState<{ source: string; url: string }>();
  useEffect(() => {
    const read = new AbortController();
    let url: string | undefined;
    readGifPreview(source, read.signal).then(
      (blob) => {
        if (read.signal.aborted) return;
        url = URL.createObjectURL(blob);
        setImage({ source, url });
      },
      () => {},
    );
    return () => {
      read.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [source]);
  const { width, height } = gif.preview;
  return (
    <button
      type="button"
      ref={ref}
      className="composer-gif-picker__tile"
      aria-label={label}
      data-tooltip={label}
      tabIndex={active ? 0 : -1}
      style={{ aspectRatio: `${width} / ${height}` }}
      onFocus={focus}
      onClick={choose}
    >
      {image?.source === source && (
        <img alt="" src={image.url} width={width} height={height} />
      )}
    </button>
  );
}

type Placed = { gif: GifResult; column: number; top: number; bottom: number };

/** Place results in two columns, each in the shorter one, like the GIPHY grid. */
function columnsFor(items: readonly GifResult[]) {
  const heights = [0, 0];
  return items.map((gif): Placed => {
    const column = heights[1] < heights[0] ? 1 : 0;
    const top = heights[column];
    heights[column] += gif.preview.height / gif.preview.width;
    return { gif, column, top, bottom: heights[column] };
  });
}

function neighbor(placed: readonly Placed[], index: number, key: string) {
  const current = placed[index];
  if (!current) return undefined;
  if (key === "Home") return 0;
  if (key === "End") return placed.length - 1;
  if (key === "ArrowUp" || key === "ArrowDown") {
    const column = placed
      .map((item, at) => ({ item, at }))
      .filter(({ item }) => item.column === current.column);
    const position = column.findIndex(({ at }) => at === index);
    return column[position + (key === "ArrowUp" ? -1 : 1)]?.at;
  }
  if (key === "ArrowLeft" || key === "ArrowRight") {
    const column = key === "ArrowLeft" ? 0 : 1;
    if (column === current.column) return undefined;
    const middle = (current.top + current.bottom) / 2;
    let best: number | undefined;
    for (const [at, item] of placed.entries())
      if (
        item.column === column &&
        (best === undefined ||
          Math.abs((item.top + item.bottom) / 2 - middle) <
            Math.abs((placed[best].top + placed[best].bottom) / 2 - middle))
      )
        best = at;
    return best;
  }
  return undefined;
}

/** A two-column grid of GIF buttons with one tab stop and arrow-key movement. */
function GifGrid({
  items,
  label,
  untitled,
  choose,
  grid,
}: {
  items: readonly GifResult[];
  label: string;
  untitled: string;
  choose: (gif: GifResult) => void;
  grid: { focusFirst?: () => void };
}) {
  const still = useSyncExternalStore(subscribeMotion, prefersStill);
  const [active, setActive] = useState(0);
  const buttons = useRef(new Map<number, HTMLButtonElement>());
  const placed = columnsFor(items);
  const current = Math.min(active, Math.max(0, items.length - 1));
  grid.focusFirst = () =>
    buttons.current.get(current)?.focus({ preventScroll: false });
  function move(event: KeyboardEvent) {
    const next = neighbor(placed, current, event.key);
    if (next === undefined) return;
    event.preventDefault();
    setActive(next);
    buttons.current.get(next)?.focus();
  }
  return (
    <fieldset
      className="composer-gif-picker__grid"
      aria-label={label}
      onKeyDown={move}
    >
      {[0, 1].map((column) => (
        <div className="composer-gif-picker__column" key={column}>
          {placed.map((item, index) =>
            item.column === column ? (
              <GifTile
                key={item.gif.id}
                gif={item.gif}
                still={still}
                label={item.gif.title || untitled}
                active={index === current}
                ref={(node) => {
                  if (node) buttons.current.set(index, node);
                  else buttons.current.delete(index);
                }}
                focus={() => setActive(index)}
                choose={() => choose(item.gif)}
              />
            ) : null,
          )}
        </div>
      ))}
    </fieldset>
  );
}

type Feed = {
  term: string;
  items: GifResult[];
  next: number | null;
  status: "loading" | "ready" | "failed";
};

export function ComposerGifPicker({
  gifKey,
  anchor,
  keyboard,
  language,
  online,
  close,
}: {
  gifKey: string;
  anchor: HTMLButtonElement;
  keyboard: boolean;
  language: EntryLanguage;
  online: boolean;
  close: (markdown?: string) => boolean;
}) {
  const text = labels[language];
  const id = useId();
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const grid = useRef<{ focusFirst?: () => void }>({}).current;
  const [query, setQuery] = useState("");
  const [composing, setComposing] = useState(false);
  const [term, setTerm] = useState("");
  const [feed, setFeed] = useState<Feed>({
    term: "",
    items: [],
    next: 0,
    status: "loading",
  });
  const reading = useRef<AbortController | null>(null);

  function load(source: string, offset: number) {
    reading.current?.abort();
    const read = new AbortController();
    reading.current = read;
    setFeed((shown) =>
      offset === 0 || shown.term !== source
        ? { term: source, items: [], next: 0, status: "loading" }
        : { ...shown, status: "loading" },
    );
    readGifPage(gifKey, source, offset, read.signal).then(
      (page) => {
        if (read.signal.aborted) return;
        setFeed((shown) => {
          if (shown.term !== source) return shown;
          const known = new Set(shown.items.map((gif) => gif.id));
          const added = page.results.filter(
            (gif) => !known.has(gif.id) && known.add(gif.id),
          );
          // Like the GIPHY grid, a page without new results ends the list.
          return {
            term: source,
            items: [...shown.items, ...added],
            next: added.length ? page.nextOffset : null,
            status: "ready",
          };
        });
      },
      () => {
        if (read.signal.aborted) return;
        setFeed((shown) =>
          shown.term === source ? { ...shown, status: "failed" } : shown,
        );
      },
    );
  }
  useEffect(() => () => reading.current?.abort(), []);

  const follow = useEffectEvent((source: string, connected: boolean) => {
    if (!connected) {
      // Pause the read. Shown results stay and continue when the connection returns.
      if (reading.current && !reading.current.signal.aborted) {
        reading.current.abort();
        setFeed((shown) =>
          shown.items.length && shown.status === "loading"
            ? { ...shown, status: "ready" }
            : shown,
        );
      }
      return;
    }
    if (feed.term !== source || !feed.items.length) load(source, 0);
  });
  useEffect(() => follow(term, online), [term, online]);

  function continueList(shown = feed, connected = online) {
    const scroll = list.current;
    if (
      !connected ||
      shown.status !== "ready" ||
      shown.next === null ||
      !shown.items.length ||
      !scroll?.clientHeight ||
      scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight > pageMargin
    )
      return;
    load(shown.term, shown.next);
  }
  // A short first page leaves the pane unscrollable. Keep filling it.
  const continueAfterRender = useEffectEvent(continueList);
  useLayoutEffect(() => continueAfterRender(feed, online), [feed, online]);

  useEffect(() => {
    if (composing) return;
    const next = gifFilter(query);
    if (next === term) return;
    const timer = setTimeout(() => setTerm(next), searchDelay);
    return () => clearTimeout(timer);
  }, [query, composing, term]);

  function choose(gif: GifResult) {
    close(gifMarkdown(gif));
  }

  const shownTerm = feed.term;
  const first = !feed.items.length;
  let state = null;
  if (first && !online)
    state = (
      <PanelState
        variant="offline"
        role="status"
        title={text.offline}
        message={text.offlineHelp}
      />
    );
  else if (first && feed.status === "loading")
    state = (
      <PanelState variant="pending" role="status" message={text.loading} />
    );
  else if (first && feed.status === "failed")
    state = (
      <PanelState
        variant="error"
        role="alert"
        title={text.failed}
        action={
          <PanelRetry onClick={() => load(shownTerm, 0)}>
            {text.retry}
          </PanelRetry>
        }
      />
    );
  else if (first)
    state = (
      <PanelState
        variant="empty"
        role="status"
        title={text.empty}
        message={shownTerm ? text.emptyFor(shownTerm) : undefined}
      />
    );
  const pageFailed = !first && feed.status === "failed";
  const pageLoading = !first && feed.status === "loading";

  return (
    <EmojiPaletteDialog
      anchor={anchor}
      keyboard={keyboard}
      title={text.title}
      search={search}
      composing={composing}
      close={() => close()}
      closeLabel={text.close}
      header={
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
            type="search"
            aria-label={text.search}
            aria-controls={`${id}-results`}
            autoComplete="off"
            spellCheck={false}
            placeholder={text.placeholder}
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
            onCompositionStart={() => setComposing(true)}
            onCompositionEnd={(event) => {
              setComposing(false);
              setQuery(event.currentTarget.value);
            }}
            onKeyDown={(event) => {
              if (
                event.key !== "ArrowDown" ||
                composing ||
                event.nativeEvent.isComposing
              )
                return;
              event.preventDefault();
              grid.focusFirst?.();
            }}
          />
          {query && (
            <button
              type="button"
              aria-label={text.clear}
              data-tooltip={text.clear}
              onClick={() => {
                setQuery("");
                setTerm("");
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
      }
    >
      <div
        className="composer-gif-picker__scroll"
        id={`${id}-results`}
        ref={list}
        onScroll={() => continueList()}
      >
        {state ?? (
          <>
            <GifGrid
              items={feed.items}
              label={text.results}
              untitled={text.untitled}
              choose={choose}
              grid={grid}
            />
            {(pageLoading || pageFailed) && (
              <PageEdge
                surface="list"
                loading={pageLoading}
                failed={pageFailed}
                description={pageFailed ? text.moreFailed : text.more}
              >
                {pageFailed && feed.next !== null && (
                  <button
                    className="page-edge__action text-action"
                    type="button"
                    onClick={() => {
                      if (online && feed.next !== null)
                        load(shownTerm, feed.next);
                    }}
                  >
                    {text.retry}
                  </button>
                )}
              </PageEdge>
            )}
          </>
        )}
      </div>
      <p className="composer-gif-picker__attribution">{text.attribution}</p>
    </EmojiPaletteDialog>
  );
}
