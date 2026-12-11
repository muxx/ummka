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
  },
};

// The official picker debounces through the GIPHY grid. Wait for a pause in typing.
const searchDelay = 300;
const pageMargin = 240;
// Favorites are read again by ID in slices, most recently starred first.
const favoriteBatch = 20;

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
  starRef,
  choose,
  focus,
  starred,
  starLabel,
  star,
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
  // The star is a sibling of the GIF button so each control keeps its own name.
  return (
    <div className="composer-gif-picker__item">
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
}: {
  items: readonly GifResult[];
  label: string;
  untitled: string;
  choose: (gif: GifResult) => void;
  grid: { focusFirst?: () => void };
  stars: StarControl;
}) {
  const still = useSyncExternalStore(subscribeMotion, prefersStill);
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

/** Favorites read again by ID. `ids` is the list when the read began. */
type FavoriteFeed = {
  ids: readonly string[];
  loaded: number;
  items: GifResult[];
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
  const [feed, setFeed] = useState<Feed>({
    term: "",
    items: [],
    next: 0,
    status: "loading",
  });
  const reading = useRef<AbortController | null>(null);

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
  function toggleStar(gif: GifResult) {
    setNotice("");
    favorites.toggle(gif.id, !starred.has(gif.id)).catch((error: unknown) => {
      setNotice(
        error === "gif_favorite_limit"
          ? text.favoritesFull
          : text.favoriteFailed,
      );
    });
  }

  function load(source: string, offset: number) {
    reading.current?.abort();
    const read = new AbortController();
    reading.current = read;
    setFeed((shown) =>
      offset === 0 || shown.term !== source
        ? { term: source, items: [], next: 0, status: "loading" }
        : { ...shown, status: "loading" },
    );
    // A pasted GIPHY link reads that one GIF by ID instead of searching.
    const link = giphyLink(source);
    if (link?.kind === "unrecognized") {
      setFeed({ term: source, items: [], next: null, status: "ready" });
      return;
    }
    const reader: Promise<GifPage> =
      link?.kind === "gif"
        ? readGifsById(gifKey, [link.id], read.signal).then((results) => ({
            results,
            nextOffset: null,
          }))
        : readGifPage(gifKey, source, offset, read.signal);
    reader.then(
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
    if (
      !connected ||
      shown.status !== "ready" ||
      shown.next === null ||
      !shown.items.length ||
      !nearEnd(list.current)
    )
      return;
    load(shown.term, shown.next);
  }
  // A short first page leaves the pane unscrollable. Keep filling it.
  const continueAfterRender = useEffectEvent(continueList);
  useLayoutEffect(() => continueAfterRender(feed, online), [feed, online]);

  const [favoriteFeed, setFavoriteFeed] = useState<FavoriteFeed | null>(null);
  const favoriteReading = useRef<AbortController | null>(null);
  function loadFavorites(ids: readonly string[], from: number) {
    favoriteReading.current?.abort();
    const read = new AbortController();
    favoriteReading.current = read;
    const slice = ids.slice(from, from + favoriteBatch);
    setFavoriteFeed((shown) =>
      from === 0 || shown?.ids !== ids
        ? { ids, loaded: 0, items: [], status: "loading" }
        : { ...shown, status: "loading" },
    );
    readGifsById(gifKey, slice, read.signal).then(
      (gifs) => {
        if (read.signal.aborted) return;
        setFavoriteFeed((shown) => {
          if (shown?.ids !== ids) return shown;
          const known = new Set(shown.items.map((gif) => gif.id));
          // A GIF that GIPHY no longer returns is left out, not unstarred.
          const added = gifs.filter(
            (gif) => !known.has(gif.id) && known.add(gif.id),
          );
          return {
            ids,
            loaded: from + slice.length,
            items: [...shown.items, ...added],
            status: "ready",
          };
        });
      },
      () => {
        if (read.signal.aborted) return;
        setFavoriteFeed((shown) =>
          shown?.ids === ids ? { ...shown, status: "failed" } : shown,
        );
      },
    );
  }
  useEffect(() => () => favoriteReading.current?.abort(), []);

  const followFavorites = useEffectEvent(
    (current: Tab, list: GifFavoritesSnapshot, connected: boolean) => {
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
      // A star added since the read began needs the list from the start.
      // Removed stars only hide their GIF.
      if (
        !shown ||
        list.ids.some((id) => !known.has(id)) ||
        (!shown.items.length &&
          shown.status === "loading" &&
          favoriteReading.current?.signal.aborted !== false)
      ) {
        if (list.ids.length) loadFavorites(list.ids, 0);
        else if (shown?.ids.length !== 0)
          setFavoriteFeed({ ids: [], loaded: 0, items: [], status: "ready" });
      }
    },
  );
  useEffect(() => followFavorites(tab, saved, online), [tab, saved, online]);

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
      shown.status !== "ready" ||
      next === null
    )
      return;
    // Read on past GIFs that GIPHY removed rather than show an empty tab.
    if (shownFavorites.length && !nearEnd(favoriteList.current)) return;
    loadFavorites(shown.ids, next);
  }
  const continueFavoritesAfterRender = useEffectEvent(continueFavorites);
  useLayoutEffect(
    () => continueFavoritesAfterRender(favoriteFeed, online, tab),
    [favoriteFeed, online, tab],
  );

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

  function selectTab(next: Tab, focus = false) {
    setTab(next);
    if (next === "favorites") setFavoritesOpened(true);
    if (focus) tabButtons.current.get(next)?.focus();
  }

  const stars = {
    starred,
    labels: { star: text.star, unstar: text.unstar },
    toggle: toggleStar,
  };

  const shownTerm = feed.term;
  const first = !feed.items.length;
  const shownLink = giphyLink(shownTerm);
  const state =
    first &&
    firstState({
      online,
      status: feed.status,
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
  const pageFailed = !first && feed.status === "failed";
  const pageLoading = !first && feed.status === "loading";

  const favoritesFirst = !shownFavorites.length;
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
            if (favoriteFeed)
              loadFavorites(favoriteFeed.ids, favoriteFeed.loaded);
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
        <div
          className="composer-gif-picker__scroll"
          id={`${id}-results`}
          ref={list}
          onScroll={() => continueList()}
        >
          {state || (
            <>
              <GifGrid
                items={feed.items}
                label={text.results}
                untitled={text.untitled}
                choose={choose}
                grid={grid}
                stars={stars}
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
                        if (online)
                          loadFavorites(favoriteFeed.ids, favoriteFeed.loaded);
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
        <p className="composer-gif-picker__attribution">{text.attribution}</p>
      </div>
    </EmojiPaletteDialog>
  );
}
