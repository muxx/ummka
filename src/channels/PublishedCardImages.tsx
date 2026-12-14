import {
  type CSSProperties,
  createContext,
  type ReactNode,
  type RefObject,
  useContext,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { useReducedMotion } from "../appearance/reduced-motion.ts";
import { WindowDialog } from "../controls/WindowDialog.tsx";
import type { EntryLanguage } from "../entry/language.ts";
import {
  type CardImagePlace,
  CardImagePostUnavailable,
  CardImageTemporarilyUnavailable,
} from "../mattermost/card-image-frame.ts";
import type { IntegrationCard } from "../mattermost/integration-cards.ts";
import type { LocalPost } from "../mattermost/local-history.ts";
import { DraftFileIcon } from "./DraftAttachmentList.tsx";
import {
  ImageStage,
  MediaDownloads,
  MediaHeader,
  MediaSave,
} from "./MediaViewer.tsx";
import { capturePostBodyFocus } from "./PostBodyDisclosure.tsx";
import { PublishedPostLink } from "./PublishedPostLink.tsx";
import { publishedLinkTarget } from "./published-link-target.ts";
import { TimelineLayoutScrollOwner } from "./reading-disclosure.ts";
import { setTimelineScrollTop } from "./timeline-viewport.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import "./published-card-images.css";

type Connection = Pick<WorkspaceConnection, "openCardImageView">;
type NativeView = Awaited<ReturnType<Connection["openCardImageView"]>>;
type ReadRequest = Parameters<NativeView["readImage"]>[0];
type Frame = NonNullable<Awaited<ReturnType<NativeView["readImage"]>>>;
type Bounds = Pick<ReadRequest, "maxWidth" | "maxHeight">;
type Target = Pick<LocalPost, "channelId" | "id" | "updateAt"> &
  Partial<Pick<LocalPost, "message">>;
type Size = { width: number; height: number };

export const CardImageConnection = createContext<{
  connection: Connection;
  modal: (dialog: HTMLDialogElement | null) => void;
} | null>(null);

function orderedImagePlaces(cards: readonly IntegrationCard[]) {
  return cards.some(
    (card) =>
      card.authorIcon || card.thumbnail || card.image || card.footerIcon,
  )
    ? JSON.stringify(
        cards.map((card) => [
          card.authorIcon?.url,
          card.thumbnail?.url,
          card.image?.url,
          card.footerIcon?.url,
        ]),
      )
    : null;
}

// A post can be visible in the timeline and the thread pane at the same time.
const postAccessEvents = new WeakMap<Connection, EventTarget>();
function accessEvents(connection: Connection) {
  let events = postAccessEvents.get(connection);
  if (!events) {
    events = new EventTarget();
    postAccessEvents.set(connection, events);
  }
  return events;
}

function openObservation(
  connection: Connection,
  { channelId, id: postId, updateAt }: Target,
  owner: AbortSignal,
) {
  const target = { channelId, postId };
  let shared:
    | {
        view: Promise<NativeView>;
        lifetime: AbortController;
        readers: number;
      }
    | undefined;
  return async (
    place: CardImagePlace & Bounds,
    signal: AbortSignal,
    retry: boolean,
  ) => {
    const active = AbortSignal.any([owner, signal]);
    active.throwIfAborted();
    let view: NativeView;
    if (!retry) {
      if (!shared) {
        const lifetime = new AbortController();
        const view = connection.openCardImageView(
          target,
          AbortSignal.any([owner, lifetime.signal]),
        );
        shared = { view, lifetime, readers: 0 };
      }
      const current = shared;
      current.readers++;
      signal.addEventListener(
        "abort",
        () => {
          if (--current.readers === 0) {
            current.lifetime.abort();
            shared = undefined;
          }
        },
        { once: true },
      );
      view = await current.view;
    } else {
      // A deliberate retry can confirm the post again without interrupting other roles.
      view = await connection.openCardImageView(target, active);
    }
    try {
      return await view.readImage({ ...place, updateAt }, active);
    } catch (error) {
      if (!active.aborted && error instanceof CardImagePostUnavailable)
        accessEvents(connection).dispatchEvent(new Event(postId));
      throw error;
    }
  };
}

type ReadFrame = ReturnType<typeof openObservation>;

export function useVisibleCardImages(
  root: RefObject<HTMLElement | null>,
  target: Target | undefined,
  cards: readonly IntegrationCard[],
) {
  const order = useMemo(() => orderedImagePlaces(cards), [cards]);
  return useVisiblePostImages(root, target, order, target?.message);
}

// Images of one post share a native view while its root is near the viewport.
// `order` names the ordered places; a change opens a new signed reader.
// `text` is the post's message at `updateAt`, the signed text that decides
// whether an image may animate.
export function useVisiblePostImages(
  root: RefObject<HTMLElement | null>,
  target: Target | undefined,
  order: string | null,
  text?: string,
) {
  const account = useContext(CardImageConnection);
  const enabled = Boolean(
    account?.connection.openCardImageView && target && order !== null,
  );
  const { channelId, id, updateAt } = target ?? {};
  const postKey = JSON.stringify([channelId, id]);
  const connection = account?.connection;
  const [denied, setDenied] = useState<{
    connection: Connection;
    postKey: string;
    updateAt?: number;
  }>();
  const onDenied = useEffectEvent(() => {
    if (connection) setDenied({ connection, postKey, updateAt });
  });
  const [visible, setVisible] = useState<{
    near: boolean;
    postKey: string;
    connection: Connection;
    signal: AbortSignal;
  }>();
  useLayoutEffect(() => {
    const element = root.current;
    if (!element || !enabled || !connection || !id) return;
    const owner = new AbortController();
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[entries.length - 1];
        if (!owner.signal.aborted && entry)
          setVisible({
            postKey,
            connection,
            signal: owner.signal,
            near: entry.isIntersecting,
          });
      },
      { root: element.closest(".timeline-scroll"), rootMargin: "240px 0px" },
    );
    accessEvents(connection).addEventListener(id, onDenied, {
      signal: owner.signal,
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      owner.abort();
    };
  }, [enabled, root, connection, postKey, id]);
  const scope =
    visible?.postKey === postKey &&
    visible.connection === connection &&
    !visible.signal.aborted
      ? visible.signal
      : undefined;
  // The host grants animation from the signed text and image places alone. A
  // reply in a thread changes only its root's updateAt, so a revision with the
  // same text and places keeps the answer. Without the text, every one counts.
  const revision = JSON.stringify([order, text ?? updateAt]);
  // A reordered snapshot can replace a signed slot even at the same timestamp.
  // biome-ignore lint/correctness/useExhaustiveDependencies: The signed reader belongs to the ordered image places and the text they were read with.
  const read = useMemo(
    () =>
      scope && connection && channelId && id && updateAt
        ? openObservation(connection, { channelId, id, updateAt }, scope)
        : undefined,
    [scope, connection, channelId, id, updateAt, revision],
  );
  const hidden =
    denied &&
    denied.connection === connection &&
    denied.postKey === postKey &&
    denied.updateAt === updateAt;
  return enabled && !hidden
    ? { postKey, scope, read, revision, near: visible?.near === true }
    : null;
}

type CardImages = NonNullable<ReturnType<typeof useVisibleCardImages>>;

const copy = {
  en: {
    open: (label: string) => `Open image: ${label}`,
    loading: "Loading image",
    unavailable: "Image could not be loaded",
    retry: "Retry",
    checking: "Checking download",
    changed: "The image at this link has changed",
    downloadUnavailable: "Download temporarily unavailable",
    preview: "Preview",
    close: "Close image",
  },
  ru: {
    open: (label: string) => `Открыть изображение: ${label}`,
    loading: "Загружаем изображение",
    unavailable: "Изображение не загрузилось",
    retry: "Повторить",
    checking: "Проверяем скачивание",
    changed: "Картинка по этой ссылке изменилась",
    downloadUnavailable: "Скачивание временно недоступно",
    preview: "Предпросмотр",
    close: "Закрыть изображение",
  },
};

function isLarge(place: CardImagePlace) {
  return !("role" in place) || place.role === "image";
}

function imageBounds(place: CardImagePlace): Bounds {
  const scale = window.devicePixelRatio || 1;
  if ("role" in place && place.role !== "image") {
    const size = Math.ceil((place.role === "thumbnail" ? 56 : 16) * scale);
    return { maxWidth: size, maxHeight: size };
  }
  return {
    maxWidth: Math.max(1, Math.ceil((window.innerWidth - 32) * scale)),
    maxHeight: Math.max(1, Math.ceil((window.innerHeight - 88) * scale)),
  };
}

function CardImageViewer({
  frame,
  motion,
  animate,
  onAnimationLost,
  read,
  place,
  onUnavailable,
  origin,
  close,
  label,
  locale,
}: {
  frame: Extract<ImageState, { kind: "ready" }>;
  // An animation already decoded for the message text.
  motion?: HTMLImageElement;
  // Present while the signed text still lets the frame animate.
  animate?: Frame["animate"];
  onAnimationLost: () => void;
  read: ReadFrame;
  place: CardImagePlace;
  onUnavailable: (kind: "failure" | "absent") => void;
  origin: HTMLButtonElement;
  close: () => void;
  label: string;
  locale: EntryLanguage;
}) {
  const [attempt, setAttempt] = useState(0);
  const [checked, setChecked] = useState<{
    read: ReadFrame;
    attempt: number;
    save?: Frame["saveOriginal"];
    issue?: "downloadUnavailable" | "changed";
  }>();
  const unavailable = useEffectEvent(onUnavailable);
  useEffect(() => {
    if (read === frame.read) return;
    const request = new AbortController();
    void read({ ...place, ...imageBounds(place) }, request.signal, attempt > 0)
      .then((current) => {
        if (request.signal.aborted) return;
        if (!current) unavailable("absent");
        else if (current.originalDigest !== frame.originalDigest)
          setChecked({ read, attempt, issue: "changed" });
        else setChecked({ read, attempt, save: current.saveOriginal });
      })
      .catch((cause) => {
        if (request.signal.aborted) return;
        if (cause instanceof CardImageTemporarilyUnavailable)
          setChecked({ read, attempt, issue: "downloadUnavailable" });
        else unavailable("failure");
      });
    return () => request.abort();
  }, [read, frame, attempt, place]);
  const confirmed =
    read === frame.read
      ? { save: frame.save, issue: undefined }
      : checked?.read === read && checked.attempt === attempt
        ? checked
        : undefined;
  const issue = confirmed?.issue;
  const downloads = useContext(MediaDownloads);
  const imageHost = useRef<HTMLDivElement>(null);
  const imageFailed = useEffectEvent(() => onUnavailable("failure"));
  // Opening the image shows its animation, even with reduced motion in text.
  const [animation, setAnimation] = useState<{
    frame: typeof frame;
    image: HTMLImageElement;
  }>();
  const animationLost = useEffectEvent(onAnimationLost);
  useEffect(() => {
    if (!animate || motion) return;
    const request = new AbortController();
    animate(request.signal).then(
      (image) => {
        if (!request.signal.aborted) setAnimation({ frame, image });
      },
      () => {
        if (!request.signal.aborted) animationLost();
      },
    );
    return () => request.abort();
  }, [frame, animate, motion]);
  const shown =
    motion ??
    (animate && animation?.frame === frame ? animation.image : undefined) ??
    frame.image;
  useLayoutEffect(() => {
    // Reuse the element decoded by the signed read. A new src assignment can
    // request the old revision again even when its grant is still alive.
    const image = shown;
    const host = imageHost.current;
    if (!host) return;
    image.draggable = false;
    image.addEventListener("error", imageFailed);
    host.append(image);
    return () => {
      image.removeEventListener("error", imageFailed);
      image.remove();
      image.style.removeProperty("transform");
    };
  }, [shown]);
  useLayoutEffect(() => {
    shown.alt = label;
  }, [shown, label]);
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const summary = useId();
  const report = useContext(CardImageConnection)?.modal;
  useLayoutEffect(() => {
    const view = dialog.current;
    if (!view) return;
    const previous = document.activeElement;
    view.showModal();
    report?.(view);
    return () => {
      const owned =
        view.contains(document.activeElement) ||
        document.activeElement === document.body;
      const restoreFocus = capturePostBodyFocus(origin);
      view.close();
      report?.(null);
      if (owned)
        queueMicrotask(() => {
          if (
            origin.isConnected &&
            (document.activeElement === document.body ||
              document.activeElement === previous)
          )
            restoreFocus();
        });
    };
  }, [origin, report]);

  return createPortal(
    <WindowDialog
      presentation="screen"
      coversViewport
      ref={dialog}
      className="media-viewer media-gallery published-card-viewer"
      aria-labelledby={heading}
      aria-describedby={summary}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <MediaHeader
        heading={heading}
        name={label}
        language={locale}
        close={close}
        closeLabel={copy[locale].close}
        actions={
          downloads && (
            <>
              <small role="status">{issue ? copy[locale][issue] : ""}</small>
              {(confirmed?.save || ((!confirmed || issue) && frame.save)) && (
                <MediaSave
                  language={locale}
                  name={label}
                  save={confirmed?.save}
                  confirmation={
                    issue
                      ? {
                          label: copy[locale].retry,
                          retry: () => setAttempt((n) => n + 1),
                        }
                      : !confirmed
                        ? { label: copy[locale].checking }
                        : undefined
                  }
                />
              )}
            </>
          )
        }
      />
      <ImageStage language={locale} close={close}>
        <div ref={imageHost} style={{ display: "contents" }} />
      </ImageStage>
      <span hidden id={summary}>
        {frame.format} · {copy[locale].preview}
      </span>
    </WindowDialog>,
    document.body,
  );
}

type ImageState =
  | { kind: "loading"; reservedFailure?: true }
  | {
      kind: "failure" | "absent";
      read: ReadFrame;
      scope: CardImages["scope"];
      revision: string;
    }
  | {
      kind: "ready";
      scope: CardImages["scope"];
      read: ReadFrame;
      // The signed text and places the frame was read with.
      revision: string;
      size: Size;
      url: string;
      originalDigest: string;
      image: HTMLImageElement;
      save?: (signal: AbortSignal) => Promise<void>;
      animate?: Frame["animate"];
      format: Frame["format"];
    };

export function PublishedCardImage({
  images,
  place: requested,
  hint,
  site,
  label,
  locale,
  fallback,
  onFallback,
}: {
  images: CardImages;
  place: CardImagePlace;
  hint?: Size;
  site?: string;
  label: string;
  locale: EntryLanguage;
  // Flows within text and replaces an absent or unsupported image.
  fallback?: ReactNode;
  onFallback?: () => void;
}) {
  const text = copy[locale];
  // Callers describe the place inline. Keep its identity while its value holds.
  const placeKey = JSON.stringify(requested);
  const place = useMemo(
    () => JSON.parse(placeKey) as CardImagePlace,
    [placeKey],
  );
  const large = isLarge(place);
  const inline = fallback !== undefined;
  const box = useRef<HTMLElement>(null);
  const scroll = useRef<{
    pane: HTMLElement;
    before: number;
  } | null>(null);
  const owner = useContext(TimelineLayoutScrollOwner);
  const [state, setState] = useState<ImageState>({ kind: "loading" });
  const [retry, setRetry] = useState(0);
  const retried = useRef(0);
  const [opening, open] = useState<{
    button: HTMLButtonElement;
    scope: AbortSignal;
  }>();
  const painted = useRef<AbortController | undefined>(undefined);
  useLayoutEffect(() => () => painted.current?.abort(), []);
  const { read, scope, revision } = images;
  const ready = state.kind === "ready" && state.scope === scope && !!scope;
  const viewer = opening?.scope === scope ? opening?.button : undefined;
  const visible = images.near;
  // A new signed revision keeps the viewport scope, and a frame keeps its
  // grant. Only the signed text says whether an image may animate, so a frame
  // read with the same text keeps animating, as after a reply in a thread.
  // When the text changes, a GIF is read again: its still stays and its
  // animation waits for the new answer. Other stills cannot animate.
  // An absent or failed image keeps its answer for the same text and places
  // too: a reply does not bring back a link's image or retry a failure. The
  // reader's Retry still reads again.
  const current =
    state.kind !== "loading" &&
    (state.read === read ||
      (state.kind !== "ready" &&
        !!scope &&
        state.scope === scope &&
        state.revision === revision));
  const [lost, setLost] = useState<ImageState>();
  const animating = ready && state.revision === revision && lost !== state;
  const gif = ready && (!!state.animate || state.format === "image/gif");
  const settled = current || (ready && (animating || !gif));
  // An older reader can refuse a new animation once the host knows a newer
  // revision. Read the frame again with the current one.
  const animationLost = useEffectEvent((frame: ImageState) => {
    if (frame.kind === "ready" && frame.read !== read) setLost(frame);
  });

  useEffect(() => {
    if (!read || settled || !visible) return;
    const request = new AbortController();
    // A failed read again keeps the still image that is already shown.
    const shown = ready;
    const deliberate = retry !== retried.current;
    retried.current = retry;
    const commit = (status: ImageState) => {
      const image = box.current;
      if (!owner && large && image) {
        const pane = image.closest<HTMLElement>(".timeline-scroll");
        if (pane) {
          const viewportTop = pane.getBoundingClientRect().top;
          const old = image.getBoundingClientRect();
          if (old.bottom <= viewportTop)
            scroll.current = { pane, before: old.height };
        }
      }
      painted.current?.abort();
      painted.current = status.kind === "ready" ? request : undefined;
      if (status.kind !== "ready") open(undefined);
      setState(status);
    };
    void read({ ...place, ...imageBounds(place) }, request.signal, deliberate)
      .then((frame) => {
        if (request.signal.aborted) return;
        if (!frame) {
          commit({ kind: "absent", read, scope, revision });
          return;
        }

        commit({
          kind: "ready",
          scope,
          read,
          revision,
          size: { width: frame.sourceWidth, height: frame.sourceHeight },
          format: frame.format,
          url: frame.url,
          originalDigest: frame.originalDigest,
          image: frame.image,
          save: frame.saveOriginal,
          animate: frame.animate,
        });
      })
      .catch((cause) => {
        if (request.signal.aborted || shown) return;
        // Text keeps the link unless a retry could still bring the image.
        const final =
          inline && !(cause instanceof CardImageTemporarilyUnavailable);
        commit({ kind: final ? "absent" : "failure", read, scope, revision });
      });
    return () => {
      if (painted.current !== request) request.abort();
    };
  }, [
    read,
    scope,
    revision,
    retry,
    place,
    large,
    inline,
    settled,
    ready,
    visible,
    owner,
  ]);

  useLayoutEffect(() => {
    const anchor = scroll.current;
    scroll.current = null;
    if (!anchor?.pane.isConnected) return;
    const after = box.current?.getBoundingClientRect().height ?? 0;
    const delta = after - anchor.before;
    if (delta) setTimelineScrollTop(anchor.pane, anchor.pane.scrollTop + delta);
  });

  // Swap to the animation only once it has decoded. The still stays otherwise.
  const [motion, setMotion] = useState<{
    frame: ImageState;
    image: HTMLImageElement;
  }>();
  // Changing the setting stops a running animation and releases its grant.
  const reducedMotion = useReducedMotion();
  const animate = animating ? state.animate : undefined;
  useEffect(() => {
    if (!animate || reducedMotion) return;
    const frame = state;
    const request = new AbortController();
    animate(request.signal).then(
      (image) => {
        if (!request.signal.aborted) setMotion({ frame, image });
      },
      () => {
        if (!request.signal.aborted) animationLost(frame);
      },
    );
    return () => request.abort();
  }, [animate, reducedMotion, state]);
  const moving =
    animating && motion?.frame === state && !reducedMotion
      ? motion.image
      : undefined;

  function invalidate(kind: "failure" | "absent") {
    if (!read) return;
    painted.current?.abort();
    setState((current) =>
      current === state ? { kind, read, scope, revision } : current,
    );
    open(undefined);
  }
  const absent = state.kind === "absent";
  const reportFallback = useEffectEvent(() => onFallback?.());
  // Each answer reports again, even when a new revision is absent as well.
  useLayoutEffect(() => {
    if (state.kind === "absent") reportFallback();
  }, [state]);
  if (absent) return fallback ?? null;
  if ("role" in place && !large)
    return (
      <span
        className={`published-card-decoration published-card-${place.role}`}
        data-card-role={place.role}
        data-published-card-part={
          place.role === "thumbnail" ? place.role : undefined
        }
        data-ready={ready || undefined}
        aria-hidden="true"
      >
        {ready && (
          <img src={state.url} alt="" onError={() => invalidate("failure")} />
        )}
      </span>
    );
  const size = state.kind === "ready" ? state.size : hint;
  const failed = state.kind === "failure";
  const holdFailure = state.kind === "loading" && state.reservedFailure;
  const style = size
    ? ({
        "--image-height-limit": `${Math.min(size.height, 320)}px`,
        "--card-image-ratio": `${size.width} / ${size.height}`,
        "--card-image-natural": `${Math.min(size.width, (320 * size.width) / size.height)}px`,
      } as CSSProperties)
    : undefined;
  const Box = inline ? "span" : "div";
  return (
    <Box
      ref={box as RefObject<HTMLDivElement>}
      className={
        inline
          ? "published-card-image published-card-image--inline"
          : "published-card-image"
      }
      data-card-role={inline ? undefined : "image"}
      data-published-card-part={inline ? undefined : "image"}
      data-state={ready ? "ready" : failed ? "failed" : "loading"}
      data-reserve-error={holdFailure || undefined}
      style={style}
    >
      {failed ? (
        <span role="alert">{text.unavailable}</span>
      ) : (
        !ready && (
          <span role="status" aria-label={text.loading}>
            <DraftFileIcon name="image" />
          </span>
        )
      )}
      {site && ready ? (
        <PublishedPostLink target={publishedLinkTarget(site)} label={label}>
          <img
            src={state.url}
            alt={label}
            onError={() => invalidate("failure")}
          />
        </PublishedPostLink>
      ) : (
        <button
          className={
            ready ? "published-card-image-open" : "published-card-image-retry"
          }
          type="button"
          tabIndex={ready || failed ? undefined : -1}
          aria-disabled={!ready && !failed ? true : undefined}
          aria-label={
            ready ? text.open(label) : failed ? undefined : text.loading
          }
          onClick={(event) => {
            if (ready) open({ button: event.currentTarget, scope });
            else if (failed) {
              setState({ kind: "loading", reservedFailure: true });
              setRetry((value) => value + 1);
            }
          }}
        >
          {failed && text.retry}
          {ready && (
            <img
              src={moving?.src ?? state.url}
              alt=""
              onError={() =>
                moving ? setMotion(undefined) : invalidate("failure")
              }
            />
          )}
        </button>
      )}
      {ready && state.animate && !moving && reducedMotion && (
        <span className="published-card-image__badge" aria-hidden="true">
          GIF
        </span>
      )}
      {ready && viewer && read && (
        <CardImageViewer
          frame={state}
          motion={moving}
          animate={animate}
          onAnimationLost={() => animationLost(state)}
          read={read}
          place={place}
          onUnavailable={invalidate}
          origin={viewer}
          close={() => open(undefined)}
          label={label}
          locale={locale}
        />
      )}
    </Box>
  );
}
