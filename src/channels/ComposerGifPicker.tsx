import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useReducedMotion } from "../appearance/reduced-motion.ts";
import type { EntryLanguage } from "../entry/language.ts";
import {
  type GifPage,
  type GifResult,
  giphyLink,
  readGifPage,
  readGifPreview,
  readGifsById,
} from "../mattermost/giphy.ts";
import { FavoriteMark } from "./ChannelFavorite.tsx";
import {
  type ComposerGifFavoritesAccount,
  composerGifFavorites,
  type GifFavoritesSnapshot,
} from "./composer-gif-favorites.ts";
import { EmojiPaletteDialog } from "./EmojiPaletteDialog.tsx";
import { GiphyAttribution } from "./GiphyAttribution.tsx";
import { PageEdge } from "./PageEdge.tsx";
import { PanelRetry, PanelState } from "./PanelState.tsx";
import "../controls/text-action.css";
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
    loadMore: "Load more",
    retry: "Retry",
    retryPreview: "Retry preview",
    offline: "GIFs can’t load offline",
    offlineHelp: "They will load when the connection returns.",
    empty: "No GIFs found",
    emptyFor: (term: string) => `Nothing matches “${term}”. Try another word.`,
    attribution: "Powered by GIPHY",
    linkUnavailable: "This GIF isn’t available",
    linkUnavailableHelp: "It may be private or removed.",
    linkUnrecognized: "This GIPHY link doesn’t point to a GIF",
    linkHelp: "Paste the address of a GIF page, an embed or a GIF file.",
    tabs: "GIF source",
    giphy: "GIPHY",
    favorites: "Favorites",
    favoriteResults: "Favorite GIFs",
    star: "Add to favorites",
    unstar: "Remove from favorites",
    favoritesLoading: "Loading favorites…",
    favoritesFailed: "Couldn’t load favorites",
    favoritesEmpty: "No favorite GIFs yet",
    favoritesEmptyHelp: "GIFs you star will appear here.",
    favoritesFull:
      "You can keep up to 200 favorite GIFs. Remove one to add another.",
    favoriteFailed: "Couldn’t update favorites.",
    unavailableFavorites:
      "Some favorite GIFs are no longer available on GIPHY.",
    removeUnavailable: "Remove unavailable",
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
    loadMore: "Показать ещё",
    retry: "Повторить",
    retryPreview: "Повторить загрузку предпросмотра",
    offline: "Без сети GIF не загрузить",
    offlineHelp: "Они загрузятся, когда появится связь.",
    empty: "GIF не найдены",
    emptyFor: (term: string) =>
      `По запросу «${term}» ничего нет. Попробуйте другое слово.`,
    attribution: "Powered by GIPHY",
    linkUnavailable: "Этот GIF недоступен",
    linkUnavailableHelp: "Возможно, он закрыт или удалён.",
    linkUnrecognized: "Эта ссылка GIPHY не ведёт на GIF",
    linkHelp: "Вставьте адрес страницы GIF, встраивания или файла GIF.",
    tabs: "Источник GIF",
    giphy: "GIPHY",
    favorites: "Избранное",
    favoriteResults: "Избранные GIF",
    star: "Добавить в избранное",
    unstar: "Убрать из избранного",
    favoritesLoading: "Загружаем избранное…",
    favoritesFailed: "Не загрузилось избранное",
    favoritesEmpty: "В избранном пока пусто",
    favoritesEmptyHelp: "Здесь появятся GIF, отмеченные звёздочкой.",
    favoritesFull:
      "В избранном может быть до 200 GIF. Уберите один, чтобы добавить новый.",
    favoriteFailed: "Не удалось изменить избранное.",
    unavailableFavorites: "Некоторые избранные GIF больше недоступны в GIPHY.",
    removeUnavailable: "Убрать недоступные",
  },
};

// The official picker debounces through the GIPHY grid. Wait for a pause in typing.
const searchDelay = 300;
const pageMargin = 240;
// Favorites are read again by ID in slices, most recently starred first.
const favoriteBatch = 20;
// GIPHY's Get GIFs by ID accepts at most 100 IDs. The host refuses more.
const maxIdsPerRead = 100;
// Pages left empty by the host's filter or by repeats, read in a row before
// waiting for the reader to ask for more.
const emptyPageLimit = 5;

// GIPHY's search term holds at most 50 characters. The host refuses more.
const maxTermChars = 50;

/** Search text within GIPHY's limit. A pasted GIPHY link is read by ID. */
function boundedQuery(value: string) {
  const chars = Array.from(value);
  return chars.length <= maxTermChars || giphyLink(value)
    ? value
    : chars.slice(0, maxTermChars).join("");
}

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

/** Reads failed previews again. `retry` changes each time the picker asks. */
type PreviewControl = {
  retry: number;
  again: () => void;
  label: string;
  text: string;
};

function GifTile({
  gif,
  still,
  label,
  active,
  ref,
  starRef,
  choose,
  focus,
  starred,
  starLabel,
  star,
  previews,
}: {
  gif: GifResult;
  still: boolean;
  label: string;
  active: boolean;
  ref: (node: HTMLButtonElement | null) => void;
  starRef: (node: HTMLButtonElement | null) => void;
  choose: () => void;
  focus: () => void;
  starred: boolean;
  starLabel: string;
  star: () => void;
  previews: PreviewControl;
}) {
  // With reduced motion only the still rendition is read. Without one the
  // tile shows its title instead of the animation.
  const source = still ? gif.preview.still : gif.preview.url;
  const [image, setImage] = useState<{
    source: string;
    attempt: number;
    url: string;
  }>();
  const [failed, setFailed] = useState<{ source: string; attempt: number }>();
  // A failed preview reads again when the picker asks, such as after a
  // reconnect. Loaded previews are kept.
  const [attempt, setAttempt] = useState(0);
  const [seenRetry, setSeenRetry] = useState(previews.retry);
  const failedNow =
    !!source && failed?.source === source && failed.attempt === attempt;
  if (previews.retry !== seenRetry) {
    setSeenRetry(previews.retry);
    if (failedNow) setAttempt(attempt + 1);
  }
  useEffect(() => {
    if (!source) return;
    const read = new AbortController();
    let url: string | undefined;
    readGifPreview(source, read.signal).then(
      (blob) => {
        if (read.signal.aborted) return;
        url = URL.createObjectURL(blob);
        setImage({ source, attempt, url });
      },
      () => {
        if (!read.signal.aborted) setFailed({ source, attempt });
      },
    );
    return () => {
      read.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [source, attempt]);
  const { width, height } = gif.preview;
  // A blob the WebView cannot decode fails like a refused read.
  const shown =
    source &&
    image?.source === source &&
    image.attempt === attempt &&
    !failedNow
      ? image.url
      : undefined;
  const state = shown
    ? "ready"
    : !source
      ? "still"
      : failedNow
        ? "failed"
        : "loading";
  // The star is a sibling of the GIF button so each control keeps its own name.
  return (
    <div className="composer-gif-picker__item">
      <button
        type="button"
        ref={ref}
        className="composer-gif-picker__tile"
        data-state={state}
        aria-label={label}
        data-tooltip={label}
        tabIndex={active ? 0 : -1}
        style={{ aspectRatio: `${width} / ${height}` }}
        onFocus={focus}
        onClick={choose}
      >
        {shown ? (
          <img
            alt=""
            src={shown}
            width={width}
            height={height}
            onError={() => {
              if (source) setFailed({ source, attempt });
            }}
          />
        ) : (
          (state === "still" || state === "failed") && (
            <span className="composer-gif-picker__title" aria-hidden="true">
              {label}
            </span>
          )
        )}
      </button>
      {state === "failed" && (
        <button
          type="button"
          className="composer-gif-picker__retry text-action"
          aria-label={previews.label}
          data-tooltip={previews.label}
          tabIndex={active ? 0 : -1}
          onFocus={focus}
          onClick={previews.again}
        >
          {previews.text}
        </button>
      )}
      <button
        type="button"
        ref={starRef}
        className="composer-gif-picker__star"
        data-gif-star
        aria-label={starLabel}
        data-tooltip={starLabel}
        aria-pressed={starred}
        tabIndex={active ? 0 : -1}
        onFocus={focus}
        onClick={star}
      >
        <FavoriteMark />
      </button>
    </div>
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

type StarControl = {
  starred: ReadonlySet<string>;
  labels: { star: string; unstar: string };
  toggle: (gif: GifResult) => void;
  /** Unstarring removes the GIF from this grid. Focus moves to its neighbor. */
  removes?: boolean;
  /** Takes focus when the last GIF leaves the grid. */
  emptied?: () => void;
};

/**
 * A two-column grid of GIF buttons, each with a star beside it. The GIFs share
 * one tab stop and arrow-key movement; Tab then reaches the current GIF's star.
 */
function GifGrid({
  items,
  label,
  untitled,
  choose,
  grid,
  stars,
  previews,
}: {
  items: readonly GifResult[];
  label: string;
  untitled: string;
  choose: (gif: GifResult) => void;
  grid: { focusFirst?: () => void };
  stars: StarControl;
  previews: PreviewControl;
}) {
  const still = useReducedMotion();
  const [active, setActive] = useState(0);
  const buttons = useRef(new Map<number, HTMLButtonElement>());
  const starButtons = useRef(new Map<number, HTMLButtonElement>());
  const refocus = useRef<number | null>(null);
  const placed = columnsFor(items);
  const current = Math.min(active, Math.max(0, items.length - 1));
  grid.focusFirst = () =>
    buttons.current.get(current)?.focus({ preventScroll: false });
  function move(event: KeyboardEvent) {
    const next = neighbor(placed, current, event.key);
    if (next === undefined) return;
    event.preventDefault();
    setActive(next);
    const onStar = (event.target as HTMLElement).hasAttribute("data-gif-star");
    (onStar ? starButtons : buttons).current.get(next)?.focus();
  }
  function star(gif: GifResult, index: number) {
    const removing = stars.removes && stars.starred.has(gif.id);
    stars.toggle(gif);
    // The grid leaves with its last GIF. Its owner takes focus.
    if (removing && items.length === 1) stars.emptied?.();
    else if (removing) refocus.current = index;
  }
  // The GIF that took the removed one's place, or the one before the last.
  useLayoutEffect(() => {
    const removed = refocus.current;
    if (removed === null || !items.length) return;
    refocus.current = null;
    const next = Math.min(removed, items.length - 1);
    setActive(next);
    buttons.current.get(next)?.focus({ preventScroll: true });
  });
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
                starRef={(node) => {
                  if (node) starButtons.current.set(index, node);
                  else starButtons.current.delete(index);
                }}
                focus={() => setActive(index)}
                choose={() => choose(item.gif)}
                starred={stars.starred.has(item.gif.id)}
                starLabel={
                  stars.starred.has(item.gif.id)
                    ? stars.labels.unstar
                    : stars.labels.star
                }
                star={() => star(item.gif, index)}
                previews={previews}
              />
            ) : null,
          )}
        </div>
      ))}
    </fieldset>
  );
}

type Feed = {
  /** The GIPHY key the pages were read with. */
  key: string;
  term: string;
  items: GifResult[];
  next: number | null;
  /** Pages in a row that added no GIF. */
  empty: number;
  /** Empty pages in a row read without the reader asking for more. */
  limit: number;
  status: "loading" | "ready" | "failed";
};

/** Favorites read again by ID. `ids` is the list when the read began. */
type FavoriteFeed = {
  key: string;
  ids: readonly string[];
  loaded: number;
  /**
   * Where `loaded` ends once the read from `loaded` succeeds. A failed or
   * paused read keeps it, so the same range is read again.
   */
  until?: number;
  items: GifResult[];
  /** Saved IDs that a successful lookup no longer returned. */
  missing: string[];
  status: "loading" | "ready" | "failed";
};

type Tab = "giphy" | "favorites";

/** The shared first-read states of a picker tab. */
function firstState({
  online,
  status,
  loading,
  failed,
  retry,
  retryLabel,
  offline,
  offlineHelp,
  empty,
  emptyHelp,
}: {
  online: boolean;
  status: "loading" | "ready" | "failed";
  loading: string;
  failed: string;
  retry: () => void;
  retryLabel: string;
  offline: string;
  offlineHelp: string;
  empty: string;
  emptyHelp?: string;
}): ReactNode {
  if (!online)
    return (
      <PanelState
        variant="offline"
        role="status"
        title={offline}
        message={offlineHelp}
      />
    );
  if (status === "loading")
    return <PanelState variant="pending" role="status" message={loading} />;
  if (status === "failed")
    return (
      <PanelState
        variant="error"
        role="alert"
        title={failed}
        action={<PanelRetry onClick={retry}>{retryLabel}</PanelRetry>}
      />
    );
  return (
    <PanelState
      variant="empty"
      role="status"
      title={empty}
      message={emptyHelp}
    />
  );
}

function firstFeed(key: string, term: string): Feed {
  return {
    key,
    term,
    items: [],
    next: 0,
    empty: 0,
    limit: emptyPageLimit,
    status: "loading",
  };
}

function nearEnd(scroll: HTMLElement | null) {
  return Boolean(
    scroll?.clientHeight &&
      scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight <=
        pageMargin,
  );
}

export function ComposerGifPicker({
  gifKey,
  account,
  anchor,
  keyboard,
  language,
  online,
  close,
}: {
  gifKey: string;
  account: ComposerGifFavoritesAccount;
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
  const favoriteList = useRef<HTMLDivElement>(null);
  const tabButtons = useRef(new Map<Tab, HTMLButtonElement>());
  const grid = useRef<{ focusFirst?: () => void }>({}).current;
  const favoriteGrid = useRef<{ focusFirst?: () => void }>({}).current;
  const [tab, setTab] = useState<Tab>("giphy");
  // Favorites render once opened, then stay to keep their position.
  const [favoritesOpened, setFavoritesOpened] = useState(false);
  const [query, setQuery] = useState("");
  const [composing, setComposing] = useState(false);
  const [term, setTerm] = useState("");
  const [feed, setFeed] = useState<Feed>(() => firstFeed(gifKey, ""));
  const reading = useRef<AbortController | null>(null);
  const [favoriteFeed, setFavoriteFeed] = useState<FavoriteFeed | null>(null);
  const favoriteReading = useRef<AbortController | null>(null);
  // A server configuration refresh can replace the key while the picker is
  // open. Nothing read with the old key is shown or continued.
  if (feed.key !== gifKey) setFeed(firstFeed(gifKey, term));
  if (favoriteFeed && favoriteFeed.key !== gifKey) setFavoriteFeed(null);
  const readKey = useRef(gifKey);
  useEffect(() => {
    if (readKey.current === gifKey) return;
    readKey.current = gifKey;
    reading.current?.abort();
    favoriteReading.current?.abort();
  }, [gifKey]);

  const favorites = composerGifFavorites(account);
  const saved = useSyncExternalStore(
    favorites.subscribe,
    favorites.getSnapshot,
  );
  useEffect(() => {
    void favorites.refresh();
  }, [favorites]);
  const starred = useMemo(() => new Set(saved.ids), [saved.ids]);
  const [notice, setNotice] = useState("");
  function toggleStar(gif: string) {
    setNotice("");
    const starring = !starred.has(gif);
    favorites.toggle(gif, starring).then(
      () => {
        if (!starring) dropFavorite(gif);
      },
      (error: unknown) => {
        setNotice(
          error === "gif_favorite_limit"
            ? text.favoritesFull
            : text.favoriteFailed,
        );
      },
    );
  }

  function load(source: string, offset: number) {
    reading.current?.abort();
    const read = new AbortController();
    reading.current = read;
    const key = gifKey;
    setFeed((shown) =>
      offset === 0 || shown.term !== source || shown.key !== key
        ? firstFeed(key, source)
        : { ...shown, status: "loading" },
    );
    // A pasted GIPHY link reads that one GIF by ID instead of searching.
    const link = giphyLink(source);
    if (link?.kind === "unrecognized") {
      setFeed({ ...firstFeed(key, source), next: null, status: "ready" });
      return;
    }
    const reader: Promise<GifPage> =
      link?.kind === "gif"
        ? readGifsById(key, [link.id], read.signal).then((results) => ({
            results,
            nextOffset: null,
          }))
        : readGifPage(key, source, offset, read.signal);
    reader.then(
      (page) => {
        if (read.signal.aborted) return;
        setFeed((shown) => {
          if (shown.term !== source || shown.key !== key) return shown;
          const known = new Set(shown.items.map((gif) => gif.id));
          const added = page.results.filter(
            (gif) => !known.has(gif.id) && known.add(gif.id),
          );
          // The host drops refused GIFs but keeps GIPHY's continuation, so a
          // page may add nothing. Keep it while it advances.
          const empty = added.length ? 0 : shown.empty + 1;
          const next = page.nextOffset;
          return {
            key,
            term: source,
            items: [...shown.items, ...added],
            next: next !== null && next > offset ? next : null,
            empty,
            limit: added.length ? emptyPageLimit : shown.limit,
            status: "ready",
          };
        });
      },
      () => {
        if (read.signal.aborted) return;
        setFeed((shown) =>
          shown.term === source && shown.key === key
            ? { ...shown, status: "failed" }
            : shown,
        );
      },
    );
  }
  useEffect(() => () => reading.current?.abort(), []);

  const follow = useEffectEvent(
    (source: string, connected: boolean, key: string) => {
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
      if (feed.term !== source || feed.key !== key || !feed.items.length)
        load(source, 0);
    },
  );
  useEffect(() => follow(term, online, gifKey), [term, online, gifKey]);

  function continueList(shown = feed, connected = online) {
    if (
      !connected ||
      shown.key !== gifKey ||
      shown.status !== "ready" ||
      shown.next === null ||
      // After a few pages without a GIF, the reader asks for more.
      shown.empty >= shown.limit ||
      // Read on past pages without a GIF rather than show an empty list.
      (shown.items.length && !nearEnd(list.current))
    )
      return;
    load(shown.term, shown.next);
  }
  // A short first page leaves the pane unscrollable. Keep filling it.
  const continueAfterRender = useEffectEvent(continueList);
  useLayoutEffect(() => continueAfterRender(feed, online), [feed, online]);

  /**
   * Reads `count` saved IDs from `from`. `keep` leaves the shown GIFs in place
   * while the slices are read again, such as after a new star.
   */
  function loadFavorites(
    ids: readonly string[],
    from: number,
    count = favoriteBatch,
    keep = false,
  ) {
    favoriteReading.current?.abort();
    const read = new AbortController();
    favoriteReading.current = read;
    const slice = ids.slice(from, from + count);
    const key = gifKey;
    const until = from + slice.length;
    setFavoriteFeed((shown) =>
      shown?.key !== key || (!keep && (from === 0 || shown.ids !== ids))
        ? {
            key,
            ids,
            loaded: 0,
            until,
            items: [],
            missing: [],
            status: "loading",
          }
        : { ...shown, ids, loaded: from, until, status: "loading" },
    );
    const parts: string[][] = [];
    for (let at = 0; at < slice.length; at += maxIdsPerRead)
      parts.push(slice.slice(at, at + maxIdsPerRead));
    // One failed part fails the range. The others stop.
    const range = new AbortController();
    const signal = AbortSignal.any([read.signal, range.signal]);
    Promise.all(parts.map((part) => readGifsById(key, part, signal))).then(
      (results) => {
        if (read.signal.aborted) return;
        const gifs = results.flat();
        setFavoriteFeed((shown) => {
          if (shown?.ids !== ids || shown.key !== key) return shown;
          // A GIF that GIPHY no longer returns is left out, not unstarred.
          // The reader can remove it to free its place in the list.
          const returned = new Set(gifs.map((gif) => gif.id));
          const asked = new Set(slice);
          const items = shown.items.filter(
            (gif) => !asked.has(gif.id) || returned.has(gif.id),
          );
          const known = new Set(items.map((gif) => gif.id));
          const added = gifs.filter(
            (gif) => !known.has(gif.id) && known.add(gif.id),
          );
          return {
            key,
            ids,
            loaded: until,
            items: [...items, ...added],
            missing: [
              ...shown.missing.filter((id) => !asked.has(id)),
              ...slice.filter((id) => !returned.has(id)),
            ],
            status: "ready",
          };
        });
      },
      () => {
        range.abort();
        if (read.signal.aborted) return;
        setFavoriteFeed((shown) =>
          shown?.ids === ids && shown.key === key
            ? { ...shown, status: "failed" }
            : shown,
        );
      },
    );
  }
  useEffect(() => () => favoriteReading.current?.abort(), []);

  /** Reads the range that failed or paused again, keeping the shown GIFs. */
  function resumeFavorites(shown: FavoriteFeed) {
    const { ids, loaded, until = 0 } = shown;
    loadFavorites(
      ids,
      loaded,
      until > loaded ? until - loaded : favoriteBatch,
      true,
    );
  }

  /**
   * A confirmed unstar shifts the later IDs. Take it out of the read list and
   * its loaded slices so the next slice continues from the saved list. The ID
   * that moved into the loaded slices is read without waiting for a scroll.
   */
  function dropFavorite(gif: string) {
    // A slice in flight was cut from the old list. It starts again from here.
    const reading = favoriteReading.current;
    if (reading && !reading.signal.aborted) reading.abort();
    setFavoriteFeed((shown) => {
      if (!shown) return shown;
      const at = shown.ids.indexOf(gif);
      if (at < 0 && shown.status !== "loading") return shown;
      return {
        key: shown.key,
        ids: at < 0 ? shown.ids : shown.ids.filter((id) => id !== gif),
        loaded: at >= 0 && at < shown.loaded ? shown.loaded - 1 : shown.loaded,
        until:
          shown.until !== undefined && at >= 0 && at < shown.until
            ? shown.until - 1
            : shown.until,
        items: shown.items.filter((item) => item.id !== gif),
        missing: shown.missing.filter((id) => id !== gif),
        status: shown.status === "loading" ? "ready" : shown.status,
      };
    });
  }

  /**
   * New stars shift the saved IDs after them. The loaded slices now end after
   * the last loaded ID still saved. Read them again from the first ID not yet
   * read, keeping the shown GIFs until the new ones arrive. GIFs kept from a
   * refresh still in flight count as read.
   */
  function refreshFavorites(shown: FavoriteFeed, ids: readonly string[]) {
    const read = new Set([
      ...shown.ids.slice(0, shown.loaded),
      ...shown.items.map((gif) => gif.id),
      ...shown.missing,
    ]);
    let loaded = 0;
    for (const [at, id] of ids.entries()) if (read.has(id)) loaded = at + 1;
    const from = ids.findIndex((id) => !read.has(id));
    if (from >= 0 && from < loaded) {
      loadFavorites(ids, from, loaded - from, true);
      return;
    }
    // The new IDs follow the loaded slices. The continuation reads them.
    const reading = favoriteReading.current;
    if (reading && !reading.signal.aborted) reading.abort();
    setFavoriteFeed({
      ...shown,
      ids,
      loaded,
      until: undefined,
      status: shown.status === "loading" ? "ready" : shown.status,
    });
  }

  const followFavorites = useEffectEvent(
    (
      current: Tab,
      list: GifFavoritesSnapshot,
      connected: boolean,
      key: string,
    ) => {
      if (current !== "favorites" || list.status !== "ready") return;
      if (!connected) {
        if (
          favoriteReading.current &&
          !favoriteReading.current.signal.aborted
        ) {
          favoriteReading.current.abort();
          setFavoriteFeed((shown) =>
            shown?.items.length && shown.status === "loading"
              ? { ...shown, status: "ready" }
              : shown,
          );
        }
        return;
      }
      const shown = favoriteFeed;
      const known = new Set(shown?.ids);
      const newStars = list.ids.some((id) => !known.has(id));
      // A star added since the read began moves the loaded slices. They are
      // read again in the saved order. A pending unstar only hides its GIF;
      // dropFavorite follows a confirmed one.
      if (
        shown?.key === key &&
        (shown.loaded || shown.items.length) &&
        newStars
      )
        refreshFavorites(shown, list.ids);
      else if (
        !shown ||
        shown.key !== key ||
        newStars ||
        (!shown.items.length &&
          shown.status === "loading" &&
          favoriteReading.current?.signal.aborted !== false)
      ) {
        if (list.ids.length) loadFavorites(list.ids, 0);
        else if (shown?.ids.length !== 0)
          setFavoriteFeed({
            key,
            ids: [],
            loaded: 0,
            items: [],
            missing: [],
            status: "ready",
          });
      }
    },
  );
  useEffect(
    () => followFavorites(tab, saved, online, gifKey),
    [tab, saved, online, gifKey],
  );

  const favoriteOrder = useMemo(
    () => new Map(saved.ids.map((value, index) => [value, index])),
    [saved.ids],
  );
  const shownFavorites = useMemo(
    () =>
      (favoriteFeed?.items ?? [])
        .filter((gif) => favoriteOrder.has(gif.id))
        .sort(
          (a, b) =>
            (favoriteOrder.get(a.id) ?? 0) - (favoriteOrder.get(b.id) ?? 0),
        ),
    [favoriteFeed?.items, favoriteOrder],
  );
  const unavailable = useMemo(
    () => (favoriteFeed?.missing ?? []).filter((id) => favoriteOrder.has(id)),
    [favoriteFeed?.missing, favoriteOrder],
  );
  function removeUnavailable() {
    if (shownFavorites.length) favoriteGrid.focusFirst?.();
    else tabButtons.current.get("favorites")?.focus();
    for (const id of unavailable) toggleStar(id);
  }
  const nextFavorite = (shown: FavoriteFeed | null) =>
    shown && shown.loaded < shown.ids.length ? shown.loaded : null;
  const favoriteNext = nextFavorite(favoriteFeed);
  function continueFavorites(
    shown = favoriteFeed,
    connected = online,
    current = tab,
  ) {
    const next = nextFavorite(shown);
    if (
      !connected ||
      current !== "favorites" ||
      !shown ||
      shown.key !== gifKey ||
      shown.status !== "ready" ||
      next === null
    )
      return;
    // A paused or interrupted range is read again before any new slice.
    if (shown.until !== undefined && shown.until > next) {
      resumeFavorites(shown);
      return;
    }
    // Slices end on a batch boundary unless an unstar emptied a place in one.
    const refill = (favoriteBatch - (next % favoriteBatch)) % favoriteBatch;
    // Read on past GIFs that GIPHY removed rather than show an empty tab.
    if (!refill && shownFavorites.length && !nearEnd(favoriteList.current))
      return;
    loadFavorites(shown.ids, next, refill || favoriteBatch);
  }
  const continueFavoritesAfterRender = useEffectEvent(continueFavorites);
  useLayoutEffect(
    () => continueFavoritesAfterRender(favoriteFeed, online, tab),
    [favoriteFeed, online, tab],
  );

  useEffect(() => {
    if (composing) return;
    const next = gifFilter(boundedQuery(query));
    if (next === term) return;
    const timer = setTimeout(() => setTerm(next), searchDelay);
    return () => clearTimeout(timer);
  }, [query, composing, term]);

  function choose(gif: GifResult) {
    close(gifMarkdown(gif));
  }

  function selectTab(next: Tab, focus = false) {
    setTab(next);
    if (next === "favorites") setFavoritesOpened(true);
    if (focus) tabButtons.current.get(next)?.focus();
  }

  const stars = {
    starred,
    labels: { star: text.star, unstar: text.unstar },
    toggle: (gif: GifResult) => toggleStar(gif.id),
  };

  // Failed previews read again on Retry or when the connection returns.
  const [previewRetry, setPreviewRetry] = useState(0);
  const [wasOnline, setWasOnline] = useState(online);
  if (online !== wasOnline) {
    setWasOnline(online);
    if (online) setPreviewRetry(previewRetry + 1);
  }
  const previews: PreviewControl = {
    retry: previewRetry,
    again: () => setPreviewRetry((count) => count + 1),
    label: text.retryPreview,
    text: text.retry,
  };

  const shownTerm = feed.term;
  const first = !feed.items.length;
  const shownLink = giphyLink(shownTerm);
  // Automatic reads stopped on empty pages. More results may still follow.
  const paused =
    online &&
    feed.status === "ready" &&
    feed.next !== null &&
    feed.empty >= feed.limit;
  // Once the reader asks for more, the edge keeps the first state's place
  // until the list ends.
  const asked =
    feed.limit > emptyPageLimit &&
    online &&
    (feed.status !== "ready" || feed.next !== null);
  const state =
    first &&
    !paused &&
    !asked &&
    firstState({
      online,
      // An empty page with a continuation is not yet an empty result.
      status:
        feed.status === "ready" && feed.next !== null ? "loading" : feed.status,
      loading: text.loading,
      failed: text.failed,
      retry: () => load(shownTerm, 0),
      retryLabel: text.retry,
      offline: text.offline,
      offlineHelp: text.offlineHelp,
      ...(shownLink?.kind === "gif"
        ? { empty: text.linkUnavailable, emptyHelp: text.linkUnavailableHelp }
        : shownLink
          ? { empty: text.linkUnrecognized, emptyHelp: text.linkHelp }
          : {
              empty: text.empty,
              emptyHelp: shownTerm ? text.emptyFor(shownTerm) : undefined,
            }),
    });
  const pageFailed = !state && feed.status === "failed";
  const pageLoading = !state && feed.status === "loading";

  const favoritesFirst = !shownFavorites.length && !unavailable.length;
  // A confirmed empty list needs no connection.
  const favoritesEmpty =
    saved.status === "ready" &&
    (!saved.ids.length ||
      (favoriteFeed?.status === "ready" && favoriteNext === null));
  const favoritesState =
    favoritesFirst &&
    (saved.status === "failed"
      ? firstState({
          online: true,
          status: "failed",
          loading: text.favoritesLoading,
          failed: text.favoritesFailed,
          retry: () => void favorites.refresh(),
          retryLabel: text.retry,
          offline: text.offline,
          offlineHelp: text.offlineHelp,
          empty: text.favoritesEmpty,
        })
      : firstState({
          online: online || favoritesEmpty,
          status: favoritesEmpty
            ? "ready"
            : saved.status === "loading" || !favoriteFeed
              ? "loading"
              : favoriteFeed.status === "ready"
                ? "loading"
                : favoriteFeed.status,
          loading: text.favoritesLoading,
          failed: text.favoritesFailed,
          retry: () => {
            if (favoriteFeed) resumeFavorites(favoriteFeed);
          },
          retryLabel: text.retry,
          offline: text.offline,
          offlineHelp: text.offlineHelp,
          empty: text.favoritesEmpty,
          emptyHelp: text.favoritesEmptyHelp,
        }));
  const favoritesPageFailed =
    !favoritesFirst && favoriteFeed?.status === "failed";
  const favoritesPageLoading =
    !favoritesFirst && favoriteFeed?.status === "loading";

  const tabs: [Tab, string][] = [
    ["giphy", text.giphy],
    ["favorites", text.favorites],
  ];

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
        <div
          role="tablist"
          className="panel-tabs composer-gif-picker__tabs"
          aria-label={text.tabs}
          onKeyDown={(event) => {
            if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key))
              return;
            event.preventDefault();
            const next =
              event.key === "Home"
                ? "giphy"
                : event.key === "End"
                  ? "favorites"
                  : tab === "giphy"
                    ? "favorites"
                    : "giphy";
            selectTab(next, true);
          }}
        >
          {tabs.map(([value, label]) => (
            <button
              key={value}
              type="button"
              role="tab"
              className="panel-tabs__tab"
              id={`${id}-${value}-tab`}
              ref={(node) => {
                if (node) tabButtons.current.set(value, node);
                else tabButtons.current.delete(value);
              }}
              aria-selected={tab === value}
              aria-controls={`${id}-${value}`}
              tabIndex={tab === value ? 0 : -1}
              onClick={() => selectTab(value)}
            >
              {label}
            </button>
          ))}
        </div>
      }
    >
      {/* Search applies only to GIPHY, so it belongs to that tab. */}
      <div
        className="composer-gif-picker__panel"
        id={`${id}-giphy`}
        role="tabpanel"
        aria-labelledby={`${id}-giphy-tab`}
        hidden={tab !== "giphy"}
      >
        <div className="composer-emoji-search composer-gif-picker__search">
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
            onChange={(event) => {
              const { value } = event.currentTarget;
              // An IME keeps its text until composition ends.
              setQuery(composing ? value : boundedQuery(value));
            }}
            onCompositionStart={() => setComposing(true)}
            onCompositionEnd={(event) => {
              setComposing(false);
              setQuery(boundedQuery(event.currentTarget.value));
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
        <div
          className="composer-gif-picker__scroll"
          id={`${id}-results`}
          ref={list}
          onScroll={() => continueList()}
        >
          {state || (
            <>
              {!first && (
                <GifGrid
                  items={feed.items}
                  label={text.results}
                  untitled={text.untitled}
                  choose={choose}
                  grid={grid}
                  stars={stars}
                  previews={previews}
                />
              )}
              {(pageLoading || pageFailed || paused) && (
                <PageEdge
                  surface="list"
                  loading={pageLoading}
                  failed={pageFailed}
                  description={
                    pageFailed ? text.moreFailed : pageLoading ? text.more : ""
                  }
                >
                  {paused && (
                    <button
                      className="page-edge__action text-action"
                      type="button"
                      onClick={(event) => {
                        // Focus waits on the edge while the page loads.
                        event.currentTarget.parentElement?.focus({
                          preventScroll: true,
                        });
                        const from = feed.next;
                        if (from === null) return;
                        setFeed((shown) => ({
                          ...shown,
                          limit: shown.empty + emptyPageLimit,
                        }));
                        load(shownTerm, from);
                      }}
                    >
                      {text.loadMore}
                    </button>
                  )}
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
      </div>
      <div
        className="composer-gif-picker__scroll"
        id={`${id}-favorites`}
        role="tabpanel"
        aria-labelledby={`${id}-favorites-tab`}
        hidden={tab !== "favorites"}
        ref={favoriteList}
        onScroll={() => continueFavorites()}
      >
        {favoritesOpened &&
          (favoritesState || (
            <>
              {unavailable.length > 0 && (
                <div className="composer-gif-picker__unavailable">
                  <p id={`${id}-unavailable`}>{text.unavailableFavorites}</p>
                  <button
                    type="button"
                    className="text-action"
                    aria-describedby={`${id}-unavailable`}
                    onClick={removeUnavailable}
                  >
                    {text.removeUnavailable}
                  </button>
                </div>
              )}
              <GifGrid
                items={shownFavorites}
                label={text.favoriteResults}
                untitled={text.untitled}
                choose={choose}
                grid={favoriteGrid}
                stars={{
                  ...stars,
                  removes: true,
                  emptied: () => tabButtons.current.get("favorites")?.focus(),
                }}
                previews={previews}
              />
              {(favoritesPageLoading || favoritesPageFailed) && (
                <PageEdge
                  surface="list"
                  loading={favoritesPageLoading}
                  failed={favoritesPageFailed}
                  description={
                    favoritesPageFailed ? text.moreFailed : text.more
                  }
                >
                  {favoritesPageFailed && favoriteFeed && (
                    <button
                      className="page-edge__action text-action"
                      type="button"
                      onClick={() => {
                        if (online) resumeFavorites(favoriteFeed);
                      }}
                    >
                      {text.retry}
                    </button>
                  )}
                </PageEdge>
              )}
            </>
          ))}
      </div>
      <div className="composer-gif-picker__footer">
        <p className="composer-gif-picker__notice" role="status">
          {notice}
        </p>
        <GiphyAttribution label={text.attribution} />
      </div>
    </EmojiPaletteDialog>
  );
}
