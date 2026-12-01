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
import { restorePostBodyFocus } from "./PostBodyDisclosure.tsx";
import { TimelineLayoutScrollOwner } from "./reading-disclosure.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import "./published-card-images.css";

type Connection = Pick<WorkspaceConnection, "openCardImageView">;
type NativeView = Awaited<ReturnType<Connection["openCardImageView"]>>;
type ReadRequest = Parameters<NativeView["readFrame"]>[0];
type Frame = NonNullable<Awaited<ReturnType<NativeView["readFrame"]>>>;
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
      return (await view).readFrame({ ...place, updateAt }, active);
    }
    // A deliberate retry can confirm the post again without interrupting other roles.
    const attempt = await connection.openCardImageView(target, active);
    try {
      return await attempt.readFrame({ ...place, updateAt }, active);
    } finally {
      await attempt.close().catch(() => {});
    }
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
  const [visible, setVisible] = useState(false);
  const [bound, bind] = useState<{
    revision: string;
    connection: Connection;
    signal: AbortSignal;
    read: ReadFrame;
  }>();

  useLayoutEffect(() => {
    const element = root.current;
    if (!element || !enabled) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry) setVisible(entry.isIntersecting);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [enabled, root]);

  const connection = account?.connection;
  useLayoutEffect(() => {
    if (!enabled || !visible || !connection || !channelId || !id || !updateAt)
      return;
    const owner = new AbortController();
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
    return () => owner.abort();
  }, [enabled, visible, connection, revision, channelId, id, updateAt]);

  return enabled
    ? {
        revision,
        read:
          visible &&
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
    maxWidth: Math.max(
      1,
      Math.ceil(Math.min(900, window.innerWidth - 24) * scale),
    ),
    maxHeight: Math.max(1, Math.ceil(window.innerHeight * 0.65 * scale)),
  };
}

function paint(canvas: HTMLCanvasElement, frame: Frame) {
  canvas.width = frame.width;
  canvas.height = frame.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw Error("Canvas unavailable");
  ctx.putImageData(
    new ImageData(frame.pixels, frame.width, frame.height),
    0,
    0,
  );
}

function CardImageViewer({
  source,
  origin,
  close,
  label,
  locale,
  format,
  size,
}: {
  source: HTMLCanvasElement;
  origin: HTMLButtonElement;
  close: () => void;
  label: string;
  locale: EntryLanguage;
  format: Frame["format"];
  size: Size;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const heading = useId();
  const summary = useId();
  const report = useContext(CardImageConnection)?.modal;
  useLayoutEffect(() => {
    const view = dialog.current;
    const picture = canvas.current;
    if (!view || !picture) return;
    const previous = document.activeElement;
    picture.width = source.width;
    picture.height = source.height;
    picture.getContext("2d")?.drawImage(source, 0, 0);
    view.showModal();
    report?.(view);
    return () => {
      const owned =
        view.contains(document.activeElement) ||
        document.activeElement === document.body;
      view.close();
      report?.(null);
      if (owned)
        queueMicrotask(() => {
          if (
            origin.isConnected &&
            (document.activeElement === document.body ||
              document.activeElement === previous)
          )
            restorePostBodyFocus(origin);
        });
    };
  }, [source, origin, report]);

  return createPortal(
    <WindowDialog
      presentation="screen"
      ref={dialog}
      className="attachment-details published-card-viewer"
      aria-labelledby={heading}
      aria-describedby={summary}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <header>
        <h2 id={heading}>{label}</h2>
        <button type="button" aria-label={copy[locale].close} onClick={close}>
          <DraftFileIcon name="close" />
        </button>
      </header>
      <div className="published-card-viewer-picture">
        <canvas
          ref={canvas}
          role="img"
          aria-label={label}
          style={{ aspectRatio: `${size.width} / ${size.height}` }}
        />
      </div>
      <footer id={summary} className="published-card-viewer-summary">
        {format} · {copy[locale].preview}
      </footer>
    </WindowDialog>,
    document.body,
  );
}

type ImageState =
  | { kind: "loading"; reservedFailure?: true }
  | { kind: "failure" | "absent" }
  | { kind: "ready"; read: ReadFrame; size: Size; format: Frame["format"] };

export function PublishedCardImage({
  images,
  card,
  role,
  hint,
  label,
  locale,
}: {
  images: CardImages;
  card: number;
  role: Role;
  hint?: Size;
  label: string;
  locale: EntryLanguage;
}) {
  const text = copy[locale];
  const large = role === "image";
  const canvas = useRef<HTMLCanvasElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const scroll = useRef<{
    pane: HTMLElement;
    top: number;
    row: HTMLElement | null;
    section: HTMLElement | null;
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
    const element = canvas.current;
    if (!read || !element || !canLoad) return;
    const request = new AbortController();
    const deliberate = retry !== retried.current;
    retried.current = retry;
    const commit = (status: ImageState) => {
      const image = box.current;
      if (large && image) {
        const pane = image.closest<HTMLElement>(".timeline-scroll");
        if (pane) {
          const viewportTop = pane.getBoundingClientRect().top;
          const old = image.getBoundingClientRect();
          const row = owner
            ? image.closest<HTMLElement>("[data-post-id]")
            : null;
          const section =
            row && image.closest<HTMLElement>("[data-published-card]");
          if (
            old.bottom <= viewportTop &&
            (!owner ||
              (row &&
                section &&
                row.getBoundingClientRect().bottom > viewportTop))
          )
            scroll.current = {
              pane,
              top: pane.scrollTop,
              row,
              section,
              before: section?.getBoundingClientRect().height ?? old.height,
            };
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
        paint(element, frame);
        commit({
          kind: "ready",
          read,
          size: { width: frame.sourceWidth, height: frame.sourceHeight },
          format: frame.format,
        });
      })
      .catch(() => {
        if (!request.signal.aborted) commit({ kind: "failure" });
      });
    return () => {
      request.abort();
      element.width = 0;
      element.height = 0;
    };
  }, [read, retry, role, card, large, canLoad, owner]);

  useLayoutEffect(() => {
    const anchor = scroll.current;
    scroll.current = null;
    if (
      !anchor?.pane.isConnected ||
      (anchor.section && !anchor.section.isConnected)
    )
      return;
    const after =
      anchor.section?.getBoundingClientRect().height ??
      box.current?.getBoundingClientRect().height ??
      0;
    const delta = after - anchor.before;
    if (!delta) return;
    if (owner && anchor.row)
      owner.resizeWithinRow(anchor.pane, anchor.row, anchor.top, delta);
    else anchor.pane.scrollTop += delta;
  });

  if (state.kind === "absent") return null;
  if (!large)
    return (
      <span
        className={`published-card-decoration published-card-${role}`}
        data-card-role={role}
        data-ready={ready || undefined}
        aria-hidden="true"
      >
        <canvas ref={canvas} width={0} height={0} />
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
        <canvas ref={canvas} width={0} height={0} />
      </button>
      {ready && opening && opening.read === read && canvas.current && (
        <CardImageViewer
          source={canvas.current}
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
