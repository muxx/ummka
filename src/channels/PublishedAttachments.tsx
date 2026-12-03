import {
  createContext,
  useCallback,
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
import { ResponseError } from "../../vendor/mattermost/index.js";
import { WindowDialog } from "../controls/WindowDialog.tsx";
import type { TeamWorkspace } from "../entry/AccountTeamWindow.tsx";
import type { EntryLanguage } from "../entry/language.ts";
import type { LocalPost } from "../mattermost/local-history.ts";
import { PdfReader, type ReaderConnection } from "./PdfReader.tsx";
import { pdfCopy } from "./pdf-copy.ts";
import type { PdfPlace } from "./pdf-layout.ts";
import {
  attachmentCopy,
  attachmentName,
  attachmentSize,
  cardFiles,
  hasDetails,
  hiddenFiles,
  type PublishedFile,
} from "./post-attachment-cards.ts";
import { useImageAddress } from "./use-image-address.ts";
import { workspaceFailure } from "./workspace-data.ts";
import "./published-attachments.css";
import "./pdf-reader.css";

type Owner = Pick<TeamWorkspace, "online" | "sessionIssue"> & {
  connection: Pick<TeamWorkspace["connection"], "readPostFiles"> &
    ReaderConnection &
    Partial<Pick<TeamWorkspace["connection"], "imageSources" | "lifetime">>;
};
type Selection = {
  row: string;
  fileId: string;
  button: HTMLButtonElement;
  scope: string;
  owner: Owner["connection"];
};

export function useAttachmentWindow(
  { connection, online, sessionIssue }: Owner,
  scope: string,
  roomTitle: string,
  resultFile?: string,
) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: Reading places belong to the signed workspace connection.
  const places = useMemo(() => new Map<string, PdfPlace>(), [connection]);
  const [selected, setSelected] = useState<Selection | null>(null);
  const activeScope = useRef<Pick<Selection, "scope" | "owner"> | null>(null);
  useLayoutEffect(() => {
    activeScope.current = { scope, owner: connection };
    return () => {
      activeScope.current = null;
    };
  }, [scope, connection]);
  if (selected && (selected.scope !== scope || selected.owner !== connection))
    setSelected(null);
  const close = useCallback(
    (row: string) =>
      setSelected((current) => (current?.row === row ? null : current)),
    [],
  );
  return useMemo(
    () => ({
      connection,
      roomTitle,
      resultFile,
      places,
      online,
      sessionIssue,
      selected,
      activeScope,
      close,
      open(row: string, fileId: string, button: HTMLButtonElement) {
        setSelected({ row, fileId, button, scope, owner: connection });
      },
    }),
    [
      connection,
      roomTitle,
      resultFile,
      places,
      online,
      sessionIssue,
      selected,
      close,
      scope,
    ],
  );
}
export const AttachmentWindow = createContext<ReturnType<
  typeof useAttachmentWindow
> | null>(null);

type DetailState =
  | { kind: "loading" | "unavailable" | "failure" | "idle" | "denied" | "gone" }
  | { kind: "ready"; file: PublishedFile; postId: string | null };

function isReadablePdf(file: PublishedFile) {
  return !file.archived && file.extension?.trim().toLowerCase() === "pdf";
}

function FileImage({
  file,
  variant,
  language,
  authorized = true,
}: {
  file: PublishedFile;
  variant: "thumbnail" | "preview";
  language: EntryLanguage;
  authorized?: boolean;
}) {
  const window = useContext(AttachmentWindow);
  const online = Boolean(window?.online && authorized);
  const [retry, setRetry] = useState(0);
  const [cachedPreview, setCachedPreview] = useState<string>();
  const obtain = online && cachedPreview !== file.id;
  const request = useMemo(
    () => ({
      fileId: file.id,
      variant,
      access: obtain ? ("obtain" as const) : ("cache" as const),
      maxWidth: variant === "thumbnail" ? 620 : 1024,
      maxHeight: variant === "thumbnail" ? 312 : 1024,
    }),
    [file.id, variant, obtain],
  );
  const source = useMemo(
    () => ({ kind: "attachment" as const, request, retry }),
    [request, retry],
  );
  const { target, address, unavailable } = useImageAddress(
    window?.connection.imageSources,
    source,
    window?.connection.lifetime,
  );
  const [failed, setFailed] = useState<typeof source>();
  const failedPreview = unavailable || failed === source;
  const text = attachmentCopy[language];
  const knownSize = Boolean(file.width && file.height);
  const width = (knownSize && file.width) || 310;
  const height = (knownSize && file.height) || 156;
  const thumbnailWidth = Math.min(width, 310, (156 * width) / height);
  return (
    <span
      ref={target}
      className={`file-image-${variant}`}
      style={
        variant === "thumbnail"
          ? { width: thumbnailWidth, height: (thumbnailWidth * height) / width }
          : undefined
      }
    >
      {address && !failedPreview && (
        <img
          key={address.url}
          alt=""
          src={address.url}
          onLoad={() => {
            if (variant === "preview" && request.access === "cache")
              setCachedPreview(file.id);
          }}
          onError={() => setFailed(source)}
        />
      )}
      {variant === "preview" && failedPreview && (
        <span className="attachment-status">
          <span role="status">
            {online ? text.previewFailure : text.previewOffline}
          </span>
          {online && (
            <button
              type="button"
              onClick={() => {
                setCachedPreview(undefined);
                setRetry((count) => count + 1);
              }}
            >
              {text.retry}
            </button>
          )}
        </span>
      )}
    </span>
  );
}

function FileDetails({
  postId,
  read,
  showMessage,
  file,
  authorName,
  fallback,
  language,
  selection,
  window,
}: {
  postId?: string;
  read: (
    signal: AbortSignal,
  ) => Promise<{ file: PublishedFile; postId: string | null } | null>;
  showMessage?: (postId: string, button: HTMLButtonElement) => void;
  file: PublishedFile;
  authorName?: string;
  fallback: string;
  language: EntryLanguage;
  selection: Selection;
  window: ReturnType<typeof useAttachmentWindow>;
}) {
  const text = attachmentCopy[language];
  const dialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const heading = useId();
  const [attempt, setAttempt] = useState(window.online ? 1 : 0);
  const [state, setState] = useState<DetailState>({ kind: "loading" });
  const { online, activeScope } = window;
  const known = postId !== undefined && hasDetails(file);
  const [openedFromCache] = useState(
    () => !online && !known && file.hasPreviewImage && !file.archived,
  );
  const [cachedAccessRevoked, setCachedAccessRevoked] = useState(false);
  const load = useEffectEvent(read);
  const failedSession = useEffectEvent((issue: "session" | "unauthorized") =>
    window.sessionIssue(issue),
  );
  if (!online && attempt) setAttempt(0);
  useEffect(() => {
    if (known || (!attempt && !openedFromCache) || !online) return;
    const request = new AbortController();
    setState({ kind: "loading" });
    void load(request.signal).then(
      (found) => {
        if (request.signal.aborted) return;
        const authorized = found && hasDetails(found.file);
        setCachedAccessRevoked(!authorized);
        setState(
          authorized ? { kind: "ready", ...found } : { kind: "unavailable" },
        );
      },
      (error) => {
        if (request.signal.aborted) return;
        const cause = workspaceFailure(error, "network");
        if (cause === "session" || cause === "unauthorized")
          failedSession(cause);
        if (
          cause === "forbidden" ||
          cause === "session" ||
          cause === "unauthorized"
        )
          setCachedAccessRevoked(true);
        setState({
          kind:
            cause === "forbidden"
              ? error instanceof ResponseError && error.response.status === 404
                ? "gone"
                : "denied"
              : cause === "session" || cause === "unauthorized"
                ? "unavailable"
                : "failure",
        });
      },
    );
    return () => request.abort();
  }, [known, attempt, online, openedFromCache]);
  useLayoutEffect(() => {
    const modal = dialog.current;
    if (!modal) return;
    const button = selection.button;
    const article = button.closest<HTMLElement>("[data-post-id]");
    const pane =
      article?.closest<HTMLElement>(".timeline-scroll") ??
      button.closest<HTMLElement>("[data-channel-files]");
    const previousFocus = document.activeElement;
    modal.showModal();
    (
      modal.querySelector<HTMLElement>("[data-pdf-focus]") ??
      closeButton.current
    )?.focus({ preventScroll: true });
    return () => {
      const ownedFocus =
        modal.contains(document.activeElement) ||
        document.activeElement === document.body;
      modal.close();
      if (!ownedFocus) return;
      queueMicrotask(() => {
        if (
          activeScope.current?.scope !== selection.scope ||
          activeScope.current?.owner !== selection.owner ||
          !pane?.isConnected ||
          (document.activeElement !== document.body &&
            document.activeElement !== previousFocus &&
            document.activeElement !== article &&
            document.activeElement !== button)
        )
          return;
        const row = article?.isConnected
          ? article
          : postId
            ? pane.querySelector<HTMLElement>(
                `[data-post-id="${CSS.escape(postId)}"]`,
              )
            : null;
        const target = button.isConnected
          ? button
          : (row?.querySelector<HTMLButtonElement>(
              `[data-file-id="${CSS.escape(selection.fileId)}"]`,
            ) ?? row);
        if (target && target === row && !target.hasAttribute("tabindex"))
          target.tabIndex = -1;
        if (target?.getClientRects().length)
          target.focus({ preventScroll: true });
      });
    };
  }, [selection, postId, activeScope]);
  const cachedImage =
    openedFromCache &&
    !cachedAccessRevoked &&
    (state.kind === "loading" || state.kind === "failure");
  const displayed =
    known || cachedImage ? file : state.kind === "ready" ? state.file : null;
  const name = displayed?.name?.trim() || fallback;
  const extension =
    displayed?.extension?.trim() ||
    /\.([a-z0-9]{1,8})$/i.exec(displayed?.name ?? "")?.[1];
  const type = extension?.toUpperCase() || displayed?.mimeType?.trim();
  const inThread = Boolean(selection.button.closest(".thread-feed"));
  const status = !online
    ? "offline"
    : !attempt && !openedFromCache
      ? state.kind === "idle"
        ? "idle"
        : "ready"
      : state.kind;
  const pdf = postId && displayed && isReadablePdf(displayed);
  const context = inThread
    ? `${text.inThread} ${window.roomTitle}`
    : window.roomTitle;
  return createPortal(
    <WindowDialog
      presentation="screen"
      ref={dialog}
      className={pdf ? "pdf-reader" : "attachment-details modal-layout"}
      aria-labelledby={heading}
      onCancel={(e) => {
        e.preventDefault();
        window.close(selection.row);
      }}
    >
      {pdf ? (
        <PdfReader
          connection={window.connection}
          online={online}
          places={window.places}
          fileId={file.id}
          postId={postId}
          name={name}
          author={authorName ?? ""}
          context={context}
          language={language}
          heading={heading}
          closeButton={closeButton}
          close={() => window.close(selection.row)}
        />
      ) : (
        <>
          <header>
            <div>
              <h2 id={heading}>{name}</h2>
            </div>
            <button
              type="button"
              ref={closeButton}
              aria-label={text.close}
              onClick={() => window.close(selection.row)}
            >
              <svg
                aria-hidden="true"
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
              >
                <path d="m6 6 12 12M18 6 6 18" />
              </svg>
            </button>
          </header>
          <section
            className="modal-scroll attachment-body"
            aria-label={text.details}
            // biome-ignore lint/a11y/noNoninteractiveTabindex: File metadata must remain keyboard-scrollable in a short window.
            tabIndex={0}
          >
            <p className="attachment-room">
              {authorName && `${authorName} · `}
              {context}
            </p>
            {displayed ? (
              <>
                {!displayed.archived && displayed.hasPreviewImage && (
                  <FileImage
                    file={displayed}
                    variant="preview"
                    language={language}
                    authorized={!cachedImage}
                  />
                )}
                {cachedImage && online && state.kind === "failure" && (
                  <div className="attachment-status">
                    <p role="status">{text.failure}</p>
                    <button
                      type="button"
                      onClick={() => setAttempt((n) => n + 1)}
                    >
                      {text.retry}
                    </button>
                  </div>
                )}
                <dl>
                  {displayed.name?.trim() && (
                    <>
                      <dt>{text.name}</dt>
                      <dd>{displayed.name}</dd>
                    </>
                  )}
                  {displayed.size !== undefined && (
                    <>
                      <dt>{text.size}</dt>
                      <dd>
                        {displayed.size === 0
                          ? text.emptySize
                          : attachmentSize(displayed.size, language)}
                      </dd>
                    </>
                  )}
                  {type && (
                    <>
                      <dt>{text.type}</dt>
                      <dd>{type}</dd>
                    </>
                  )}
                  {Boolean(displayed.width && displayed.height) && (
                    <>
                      <dt>{text.dimensions}</dt>
                      <dd>
                        {displayed.width} × {displayed.height} px
                      </dd>
                    </>
                  )}
                </dl>
                {displayed.archived && <p>{text.archived}</p>}
              </>
            ) : (
              <div className="attachment-status">
                <div role="status">
                  {status === "loading" ? (
                    <>
                      <h3>{text.pending}</h3>
                      <p>{text.serverDetail}</p>
                    </>
                  ) : status === "offline" ||
                    status === "ready" ||
                    status === "idle" ? (
                    <>
                      <h3>
                        {status === "idle" ? text.idleTitle : text.offlineTitle}
                      </h3>
                      <p>{text[status]}</p>
                    </>
                  ) : (
                    <p>{text[status]}</p>
                  )}
                </div>
                {status === "loading" && (
                  <button
                    type="button"
                    onClick={() => {
                      setAttempt(0);
                      setState({ kind: "idle" });
                    }}
                  >
                    {text.cancel}
                  </button>
                )}
                {["offline", "ready", "idle", "failure"].includes(status) && (
                  <button
                    type="button"
                    disabled={!online}
                    onClick={() => {
                      setState({ kind: "loading" });
                      setAttempt((n) => n + 1);
                    }}
                  >
                    {status === "failure" ? text.retry : text.load}
                  </button>
                )}
              </div>
            )}
          </section>
          {state.kind === "ready" && state.postId && showMessage && (
            <footer>
              <button
                type="button"
                onClick={() => {
                  if (!state.postId) return;
                  if (dialog.current) dialog.current.returnValue = "navigate";
                  window.close(selection.row);
                  showMessage(state.postId, selection.button);
                }}
              >
                {language === "ru" ? "К сообщению" : "Go to message"}
              </button>
            </footer>
          )}
        </>
      )}
    </WindowDialog>,
    document.body,
  );
}

export function PublishedAttachments({
  post,
  authorName,
  language,
}: {
  post: LocalPost;
  authorName: string;
  language: EntryLanguage;
}) {
  const window = useContext(AttachmentWindow);
  const row = useId();
  const observation = post.attachments;
  const files = useMemo(
    () => (observation ? cardFiles(observation) : []),
    [observation],
  );
  const text = attachmentCopy[language];
  const selected = window?.selected?.row === row ? window.selected : null;
  const file = selected && files.find((entry) => entry.id === selected.fileId);
  const close = window?.close;
  useLayoutEffect(() => () => close?.(row), [close, row]);
  useLayoutEffect(() => {
    if (selected && (!file || observation?.redactedFileCount)) close?.(row);
  }, [selected, file, observation?.redactedFileCount, close, row]);
  if (observation?.redactedFileCount)
    return (
      <p className="attachment-hidden">
        {hiddenFiles(observation.redactedFileCount, language)}
      </p>
    );
  if (!files.length || !window) return null;
  return (
    <>
      <ul className="post-files">
        {files.map((item, i) => {
          return (
            <li key={item.id}>
              <AttachmentButton
                item={item}
                index={i}
                language={language}
                addressed={window.resultFile === item.id}
                offlineOwner={window.online ? undefined : window.connection}
                open={(button) => window.open(row, item.id, button)}
              />
            </li>
          );
        })}
      </ul>
      {selected && file && (
        <FileDetails
          key={file.id}
          postId={post.id}
          read={async (signal) => {
            const files = await window.connection.readPostFiles(
              post.channelId,
              post.id,
              signal,
            );
            const found = files.find((f) => f.id === file.id);
            return found ? { file: found, postId: post.id } : null;
          }}
          file={file}
          authorName={authorName}
          fallback={`${text.file} ${files.indexOf(file) + 1}`}
          language={language}
          selection={selected}
          window={window}
        />
      )}
    </>
  );
}

function AttachmentButton({
  item,
  index,
  language,
  addressed,
  offlineOwner,
  open,
}: {
  item: PublishedFile;
  index: number;
  language: EntryLanguage;
  addressed?: boolean;
  offlineOwner?: ReaderConnection;
  open: (button: HTMLButtonElement) => void;
}) {
  const text = attachmentCopy[language];
  const name = attachmentName(item, index + 1, language);
  const [missing, setMissing] = useState<ReaderConnection>();
  const pdf = isReadablePdf(item);
  useEffect(() => {
    if (!offlineOwner || !pdf) return;
    try {
      return offlineOwner.observeOriginal(item.id, (state) =>
        setMissing(state.status === "missing" ? offlineOwner : undefined),
      ).close;
    } catch {
      setMissing(undefined);
    }
  }, [item.id, offlineOwner, pdf]);
  const cue =
    pdf && missing && missing === offlineOwner
      ? pdfCopy[language].offlineCard
      : null;
  return (
    <button
      type="button"
      className="post-file"
      data-thumbnail={(!item.archived && item.hasPreviewImage) || undefined}
      data-file-id={item.id}
      data-navigation-file={addressed || undefined}
      data-unnamed={!hasDetails(item) || undefined}
      aria-label={[
        `${text.open} ${item.name?.trim() || index + 1}`,
        item.size !== undefined && attachmentSize(item.size, language),
        !hasDetails(item) && text.onServer,
        item.archived && text.archived,
        cue,
      ]
        .filter(Boolean)
        .join(", ")}
      onClick={(event) => open(event.currentTarget)}
    >
      {!item.archived && item.hasPreviewImage && (
        <FileImage file={item} variant="thumbnail" language={language} />
      )}
      <span className="post-file-label">
        <svg
          aria-hidden="true"
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
        >
          {item.mimeType?.startsWith("image/") ? (
            <>
              <rect x="3" y="4" width="18" height="16" rx="2" />
              <circle cx="8" cy="9" r="1" />
              <path d="m4 17 5-5 3 3 3-4 5 6" />
            </>
          ) : (
            <path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8zM14 3v5h5M8 13h8M8 17h5" />
          )}
        </svg>
        <bdi className="post-file-name">{name}</bdi>
        {item.size !== undefined && (
          <small>{attachmentSize(item.size, language)}</small>
        )}
        {!hasDetails(item) && <small>{text.onServer}</small>}
        {item.archived && <small>{text.archived}</small>}
        {cue && <small>{cue}</small>}
      </span>
    </button>
  );
}

export function ChannelFileCard({
  file,
  index,
  language,
  read,
  showMessage,
}: {
  file: PublishedFile;
  index: number;
  language: EntryLanguage;
  read: (
    signal: AbortSignal,
  ) => Promise<{ file: PublishedFile; postId: string | null }>;
  showMessage?: (postId: string, button: HTMLButtonElement) => void;
}) {
  const window = useContext(AttachmentWindow);
  const row = useId();
  if (!window) return null;
  return (
    <>
      <AttachmentButton
        item={file}
        index={index}
        language={language}
        open={(button) => window.open(row, file.id, button)}
      />
      <ChannelFileDetails
        row={row}
        file={file}
        read={read}
        showMessage={showMessage}
        language={language}
      />
    </>
  );
}

export function ChannelFileDetails({
  row,
  file,
  read,
  showMessage,
  language,
}: {
  row: string;
  file: PublishedFile;
  read: (
    signal: AbortSignal,
  ) => Promise<{ file: PublishedFile; postId: string | null }>;
  showMessage?: (postId: string, button: HTMLButtonElement) => void;
  language: EntryLanguage;
}) {
  const window = useContext(AttachmentWindow);
  const close = window?.close;
  useLayoutEffect(() => () => close?.(row), [close, row]);
  const selected = window?.selected;
  if (!window || selected?.row !== row || selected.fileId !== file.id)
    return null;
  return (
    <FileDetails
      key={file.id}
      file={file}
      read={read}
      showMessage={showMessage}
      language={language}
      selection={selected}
      window={window}
      fallback={attachmentCopy[language].details}
    />
  );
}
