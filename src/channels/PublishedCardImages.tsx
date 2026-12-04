import {
  type CSSProperties,
  createContext,
  type RefObject,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { WindowDialog } from "../controls/WindowDialog.tsx";
import type { EntryLanguage } from "../entry/language.ts";
import type { IntegrationCard } from "../mattermost/integration-cards.ts";
import type { LocalPost } from "../mattermost/local-history.ts";
import { DraftFileIcon } from "./DraftAttachmentList.tsx";
import { ImageStage, MediaHeader } from "./MediaViewer.tsx";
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
type Role = ReadRequest["role"];
type Target = Pick<LocalPost, "channelId" | "id" | "updateAt">;
type Size = { width: number; height: number };

export const CardImageConnection = createContext<{
  connection: Connection;
  modal: (dialog: HTMLDialogElement | null) => void;
} | null>(null);

function orderedImagePlaces(cards: readonly IntegrationCard[]) {
  return JSON.stringify(
    cards.map((card) => [
      card.authorIcon?.url,
      card.thumbnail?.url,
      card.image?.url,
      card.footerIcon?.url,
    ]),
  );
}

function openObservation(
  connection: Connection,
  { channelId, id: postId, updateAt }: Target,
  owner: AbortSignal,
) {
  const target = { channelId, postId };
  let view: Promise<NativeView> | undefined;
  return async (
    place: Omit<ReadRequest, "updateAt">,
    signal: AbortSignal,
    retry: boolean,
  ) => {
    const active = AbortSignal.any([owner, signal]);
    active.throwIfAborted();
    if (!retry) {
      view ??= connection.openCardImageView(target, owner);
      return (await view).readImage({ ...place, updateAt }, active);
    }
    // A deliberate retry can confirm the post again without interrupting other roles.
    const attempt = await connection.openCardImageView(target, active);
    // The attempt owns the image address for as long as this place remains visible.
    return attempt.readImage({ ...place, updateAt }, active);
  };
}

type ReadFrame = ReturnType<typeof openObservation>;

export function useVisibleCardImages(
  root: RefObject<HTMLElement | null>,
  target: Target | undefined,
  cards: readonly IntegrationCard[],
) {
  const account = useContext(CardImageConnection);
  const enabled = Boolean(
    account?.connection.openCardImageView &&
      target &&
      cards.some(
        (card) =>
          card.authorIcon || card.thumbnail || card.image || card.footerIcon,
      ),
  );
  const order = useMemo(() => orderedImagePlaces(cards), [cards]);
  const { channelId, id, updateAt } = target ?? {};
  const revision = JSON.stringify([channelId, id, updateAt, order]);
  const [bound, bind] = useState<{
    revision: string;
    connection: Connection;
    signal: AbortSignal;
    read: ReadFrame;
  }>();

  const connection = account?.connection;
  useLayoutEffect(() => {
    const element = root.current;
    if (!element || !enabled || !connection || !channelId || !id || !updateAt)
      return;
    const owner = new AbortController();
    const observer = new IntersectionObserver(
      (entries) => {
        if (
          owner.signal.aborted ||
          !entries.some((entry) => entry.isIntersecting)
        )
          return;
        observer.disconnect();
        bind({
          revision,
          connection,
          signal: owner.signal,
          read: openObservation(
            connection,
            { channelId, id, updateAt },
            owner.signal,
          ),
        });
      },
      { root: element.closest(".timeline-scroll"), rootMargin: "240px 0px" },
    );
    observer.observe(element);
    return () => {
      observer.disconnect();
      owner.abort();
    };
  }, [enabled, root, connection, revision, channelId, id, updateAt]);

  return enabled
    ? {
        revision,
        read:
          bound?.revision === revision &&
          bound.connection === connection &&
          !bound.signal.aborted
            ? bound.read
            : undefined,
      }
    : null;
}

type CardImages = NonNullable<ReturnType<typeof useVisibleCardImages>>;

const copy = {
  en: {
    open: (label: string) => `Open image: ${label}`,
    loading: "Loading image",
    unavailable: "Image could not be loaded",
    retry: "Retry",
    preview: "Preview",
    close: "Close image",
  },
  ru: {
    open: (label: string) => `Открыть изображение: ${label}`,
    loading: "Загружаем изображение",
    unavailable: "Изображение не загрузилось",
    retry: "Повторить",
    preview: "Предпросмотр",
    close: "Закрыть изображение",
  },
};

function imageBounds(role: Role) {
  const scale = window.devicePixelRatio || 1;
  if (role !== "image") {
    const size = Math.ceil((role === "thumbnail" ? 56 : 16) * scale);
    return { maxWidth: size, maxHeight: size };
  }
  return {
    maxWidth: Math.max(1, Math.ceil((window.innerWidth - 32) * scale)),
    maxHeight: Math.max(1, Math.ceil((window.innerHeight - 88) * scale)),
  };
}

function CardImageViewer({
  source,
  onError,
  origin,
  close,
  label,
  locale,
  format,
  size,
  save,
}: {
  save?: (signal: AbortSignal) => Promise<void>;
  source: string;
  onError: () => void;
  origin: HTMLButtonElement;
  close: () => void;
  label: string;
  locale: EntryLanguage;
  format: Frame["format"];
  size: Size;
}) {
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
        save={save}
      />
      <ImageStage language={locale} close={close}>
        <img
          src={source}
          onError={onError}
          alt={label}
          draggable={false}
          style={{ aspectRatio: `${size.width} / ${size.height}` }}
        />
      </ImageStage>
      <span hidden id={summary}>
        {format} · {copy[locale].preview}
      </span>
    </WindowDialog>,
    document.body,
  );
}

type ImageState =
  | { kind: "loading"; reservedFailure?: true }
  | { kind: "failure" | "absent" }
  | {
      kind: "ready";
      read: ReadFrame;
      size: Size;
      url: string;
      save?: (signal: AbortSignal) => Promise<void>;
      format: Frame["format"];
    };

export function PublishedCardImage({
  images,
  card,
  role,
  hint,
  site,
  label,
  locale,
}: {
  images: CardImages;
  card: number;
  role: Role;
  hint?: Size;
  site?: string;
  label: string;
  locale: EntryLanguage;
}) {
  const text = copy[locale];
  const large = role === "image";
  const box = useRef<HTMLDivElement>(null);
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
    read: ReadFrame;
  }>();
  const read = images.read;
  const ready = state.kind === "ready" && state.read === read;
  const canLoad = state.kind !== "failure" && state.kind !== "absent";

  useEffect(() => {
    if (!read || !canLoad) return;
    const request = new AbortController();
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
      setState(status);
    };
    void read({ card, role, ...imageBounds(role) }, request.signal, deliberate)
      .then((frame) => {
        if (request.signal.aborted) return;
        if (!frame) {
          commit({ kind: "absent" });
          return;
        }

        commit({
          kind: "ready",
          read,
          size: { width: frame.sourceWidth, height: frame.sourceHeight },
          format: frame.format,
          url: frame.url,
          save: frame.saveOriginal,
        });
      })
      .catch(() => {
        if (!request.signal.aborted) commit({ kind: "failure" });
      });
    return () => {
      request.abort();
    };
  }, [read, retry, role, card, large, canLoad, owner]);

  useLayoutEffect(() => {
    const anchor = scroll.current;
    scroll.current = null;
    if (!anchor?.pane.isConnected) return;
    const after = box.current?.getBoundingClientRect().height ?? 0;
    const delta = after - anchor.before;
    if (delta) setTimelineScrollTop(anchor.pane, anchor.pane.scrollTop + delta);
  });

  function displayFailed() {
    setState((current) => (current === state ? { kind: "failure" } : current));
    open(undefined);
  }
  if (state.kind === "absent") return null;
  if (!large)
    return (
      <span
        className={`published-card-decoration published-card-${role}`}
        data-card-role={role}
        data-published-card-part={role === "thumbnail" ? role : undefined}
        data-ready={ready || undefined}
        aria-hidden="true"
      >
        {ready && <img src={state.url} alt="" onError={displayFailed} />}
      </span>
    );
  const size = state.kind === "ready" ? state.size : hint;
  const failed = state.kind === "failure";
  const holdFailure = state.kind === "loading" && state.reservedFailure;
  const style = size
    ? ({
        "--card-image-ratio": `${size.width} / ${size.height}`,
        "--card-image-natural": `${Math.min(size.width, (320 * size.width) / size.height)}px`,
      } as CSSProperties)
    : undefined;
  return (
    <div
      ref={box}
      className="published-card-image"
      data-card-role="image"
      data-published-card-part="image"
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
          <img src={state.url} alt={label} onError={displayFailed} />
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
            if (ready) open({ read: state.read, button: event.currentTarget });
            else if (failed) {
              setState({ kind: "loading", reservedFailure: true });
              setRetry((value) => value + 1);
            }
          }}
        >
          {failed && text.retry}
          {ready && <img src={state.url} alt="" onError={displayFailed} />}
        </button>
      )}
      {ready && opening && opening.read === read && (
        <CardImageViewer
          source={state.url}
          save={state.save}
          onError={displayFailed}
          origin={opening.button}
          close={() => open(undefined)}
          label={label}
          locale={locale}
          format={state.format}
          size={state.size}
        />
      )}
    </div>
  );
}
