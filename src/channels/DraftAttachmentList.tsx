import {
  type RefObject,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { WindowDialog } from "../controls/WindowDialog.tsx";
import type { EntryLanguage } from "../entry/language.ts";
import type {
  ImageSources,
  ImageTarget,
} from "../mattermost/account-image-sources.ts";
import type { DraftAttachment } from "./composer-attachments.ts";
import {
  composerFileCopy,
  draftFileFailure,
  draftFileName,
  draftFileNotice,
  draftFileSize,
} from "./composer-file-copy.ts";
import {
  type DraftFile,
  type DraftNotice,
  isFileTransferring,
} from "./composer-file-workspace.ts";
import { attachmentCopy } from "./post-attachment-cards.ts";
import { useImageAddress } from "./use-image-address.ts";
import "./draft-attachments.css";

const icons = {
  attachment:
    "M21.4 11.5 12 20.9a5 5 0 0 1-7.1-7.1l9.4-9.4a3.3 3.3 0 0 1 4.7 4.7l-9.4 9.4a1.7 1.7 0 0 1-2.4-2.4l8.7-8.7",
  document:
    "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zm0 0v6h6M8 13h8m-8 4h8",
  image: "M3 4h18v16H3zM3 16l5-5 4 4 3-3 6 6M16 8h.01",
  close: "M6 6l12 12M18 6 6 18",
  failure: "M12 8v4m0 4h.01M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0Z",
} as const;

export function DraftFileIcon({ name }: { name: keyof typeof icons }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={icons[name]} />
    </svg>
  );
}

function transferPercent({ upload }: DraftFile) {
  if (upload.kind === "processing") return 100;
  if (upload.kind !== "reading") return undefined;
  const total = upload.length && BigInt(upload.length);
  return total
    ? Math.min(100, Number((BigInt(upload.bytesRead) * 100n) / total))
    : undefined;
}

function stateText(file: DraftFile, language: EntryLanguage, online: boolean) {
  const copy = composerFileCopy[language];
  const { upload } = file;
  const size = upload.kind === "ready" ? upload.size : file.document.size;
  const prefix = size === null ? "" : `${draftFileSize(size, language)} · `;
  if (upload.kind === "failed" || upload.kind === "selected") {
    const failure = prefix + draftFileFailure(file, language);
    const canRetry = upload.kind === "selected" || upload.failure.canRetry;
    return !online && canRetry
      ? `${failure}. ${copy.retryOffline}`
      : `${failure}.`;
  }
  if (upload.kind === "ready") return prefix + copy.ready;
  if (upload.kind === "processing") return prefix + copy.processing;
  const percent = transferPercent(file);
  return (
    prefix + copy.uploading + (percent === undefined ? "" : ` · ${percent} %`)
  );
}

type ImageAccount = {
  imageSources: ImageSources;
  lifetime: AbortSignal;
  online: boolean;
};
function DraftThumbnail({
  file,
  account,
}: {
  file: DraftAttachment;
  account: ImageAccount;
}) {
  const local = "upload" in file && file.upload.kind !== "ready";
  const workspace = "upload" in file ? file.workspace : undefined;
  const id =
    "upload" in file && file.upload.kind === "ready" ? file.upload.id : file.id;
  const access = local || account.online ? "obtain" : "cache";
  const source = useMemo<ImageTarget | undefined>(() => {
    if (local)
      return workspace === undefined
        ? undefined
        : { kind: "draft", workspace, file: id };
    return {
      kind: "attachment",
      request: {
        fileId: id,
        variant: "thumbnail",
        access,
        maxWidth: 128,
        maxHeight: 128,
      },
    };
  }, [local, workspace, id, access]);
  const { target, address } = useImageAddress(
    account.imageSources,
    source,
    account.lifetime,
  );
  const [failed, setFailed] = useState<string>();
  return (
    <span className="draft-attachment__thumbnail" ref={target}>
      {address && failed !== address.url ? (
        <img src={address.url} alt="" onError={() => setFailed(address.url)} />
      ) : (
        <DraftFileIcon name="image" />
      )}
    </span>
  );
}

type TileActions = Pick<
  Props<DraftAttachment>,
  "online" | "language" | "disabled" | "holdId" | "imageAccount"
> & {
  file: DraftAttachment;
  open(button: HTMLButtonElement): void;
  remove(button: HTMLButtonElement): Promise<void>;
  retry(): Promise<boolean>;
};

function AttachmentTile({
  file,
  imageAccount,
  language,
  online,
  disabled,
  holdId,
  open,
  remove,
  retry,
}: TileActions) {
  const label = composerFileCopy[language];
  const selected = "upload" in file ? file : null;
  const retained = "upload" in file ? null : file;
  const unknown = retained !== null && retained.name === null;
  const name = selected
    ? draftFileName(selected)
    : (retained?.name ?? label.unknownName);
  const upload = selected?.upload;
  const active = selected !== null && isFileTransferring(selected);
  const failed = upload?.kind === "failed" || upload?.kind === "selected";
  const percent = selected ? transferPercent(selected) : undefined;
  const description = selected
    ? stateText(selected, language, online)
    : unknown
      ? label.unknownDetails
      : retained?.size == null
        ? ""
        : draftFileSize(String(retained.size), language);
  // A provider can omit its size until the server confirms the upload.
  // Reserve using a fixed size label throughout that selection.
  const longestStatus =
    selected && !failed
      ? (selected.document.size === null
          ? language === "ru"
            ? "1023,9 МБ"
            : "1023.9 MB"
          : draftFileSize(selected.document.size, language)) +
        " · " +
        label.uploading +
        " · 100 %"
      : undefined;
  const image =
    selected?.document.mimeType?.startsWith("image/") ||
    /\.(?:avif|bmp|gif|heic|heif|jpe?g|png|tiff?|webp)$/i.test(name);
  const content = (
    <>
      {imageAccount && image ? (
        <DraftThumbnail account={imageAccount} file={file} />
      ) : (
        <DraftFileIcon name={image ? "image" : "document"} />
      )}
      <span>{name}</span>
    </>
  );
  const status = useId();
  const close = useRef<HTMLButtonElement>(null);
  const retryButton = useRef<HTMLButtonElement>(null);
  const restoreRetry = useRef(false);
  useLayoutEffect(() => {
    if (!failed && restoreRetry.current) {
      restoreRetry.current = false;
      close.current?.focus({ preventScroll: true });
    }
  }, [failed]);
  return (
    <li
      className="draft-attachment"
      data-draft-file={file.id}
      data-thumbnail={(Boolean(imageAccount) && image) || undefined}
      data-state={active ? "uploading" : failed ? "failed" : "ready"}
    >
      {unknown ? (
        <span className="draft-attachment__name" aria-describedby={status}>
          {content}
        </span>
      ) : (
        <button
          className="draft-attachment__name"
          type="button"
          aria-describedby={description ? status : undefined}
          onClick={(event) => open(event.currentTarget)}
        >
          {content}
        </button>
      )}
      <button
        ref={close}
        className="draft-attachment__remove"
        type="button"
        aria-disabled={disabled || undefined}
        aria-describedby={holdId}
        aria-label={
          unknown
            ? label.removeUnknown
            : active
              ? label.cancel(name)
              : label.remove(name)
        }
        onClick={(event) => {
          if (!disabled) void remove(event.currentTarget);
        }}
      >
        <DraftFileIcon name="close" />
      </button>
      {description && (
        <span
          className="draft-attachment__status"
          data-measured={longestStatus ? true : undefined}
          id={status}
        >
          <span>
            {failed && <DraftFileIcon name="failure" />}
            {description}
          </span>
          {longestStatus && (
            <span aria-hidden="true" className="draft-attachment__measure">
              {longestStatus}
            </span>
          )}
        </span>
      )}
      {active && (
        <div
          className="draft-attachment__progress"
          role="progressbar"
          aria-label={label.uploadLabel(name)}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
          aria-valuetext={
            upload?.kind === "processing" ? label.processing : undefined
          }
        >
          <span style={{ width: `${percent ?? 0}%` }} />
        </div>
      )}
      {(upload?.kind === "selected" ||
        (upload?.kind === "failed" && upload.failure.canRetry)) && (
        <button
          ref={retryButton}
          className="draft-attachment__retry"
          type="button"
          aria-label={label.retryName(name)}
          aria-describedby={holdId ? `${status} ${holdId}` : status}
          aria-disabled={!online || disabled || undefined}
          onClick={() => {
            if (!online || disabled) return;
            restoreRetry.current =
              document.activeElement === retryButton.current;
            void retry().then((started) => {
              if (!started) restoreRetry.current = false;
            });
          }}
        >
          {label.retry}
        </button>
      )}
    </li>
  );
}

function DraftFileDetails({
  file,
  language,
  from,
  close,
}: {
  file: DraftAttachment;
  language: EntryLanguage;
  from: HTMLButtonElement;
  close: () => void;
}) {
  const text = attachmentCopy[language];
  const heading = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const modal = dialog.current;
    if (!modal) return;
    modal.showModal();
    closeButton.current?.focus({ preventScroll: true });
    return () => {
      modal.close();
      if (from.isConnected) from.focus({ preventScroll: true });
    };
  }, [from]);
  const selected = "upload" in file ? file : null;
  const name =
    "upload" in file
      ? draftFileName(file)
      : (file.name ?? composerFileCopy[language].unknownName);
  const size =
    "upload" in file
      ? file.upload.kind === "ready"
        ? file.upload.size
        : file.document.size
      : file.size === null
        ? null
        : String(file.size);
  const type =
    /\.([a-z0-9]{1,8})$/i.exec(name)?.[1]?.toUpperCase() ??
    selected?.document.mimeType;
  return (
    <WindowDialog
      presentation="screen"
      className="attachment-details modal-layout draft-file-details"
      ref={dialog}
      aria-labelledby={heading}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <header>
        <h2 id={heading}>{name}</h2>
        <button
          ref={closeButton}
          type="button"
          aria-label={text.close}
          onClick={close}
        >
          <DraftFileIcon name="close" />
        </button>
      </header>
      <section
        className="modal-scroll attachment-body"
        aria-label={text.details}
      >
        <dl>
          <dt>{text.name}</dt>
          <dd>{name}</dd>
          {size !== null && (
            <>
              <dt>{text.size}</dt>
              <dd>{draftFileSize(size, language)}</dd>
            </>
          )}
          {type && (
            <>
              <dt>{text.type}</dt>
              <dd>{type}</dd>
            </>
          )}
        </dl>
      </section>
    </WindowDialog>
  );
}

type Props<File extends DraftAttachment> = {
  imageAccount?: ImageAccount;
  language: EntryLanguage;
  thread: boolean;
  online: boolean;
  disabled: boolean;
  holdId?: string;
  files: File[];
  notice: DraftNotice | null;
  field: RefObject<HTMLTextAreaElement | null>;
  remove(file: File): Promise<boolean>;
  retry(file: File): Promise<boolean>;
};

export function DraftAttachmentList<File extends DraftAttachment>({
  imageAccount,
  language,
  thread,
  online,
  disabled,
  holdId,
  files,
  notice,
  field,
  remove,
  retry,
}: Props<File>) {
  const label = composerFileCopy[language];
  const list = useRef<HTMLUListElement>(null);
  const [detail, setDetail] = useState<{
    id: string;
    button: HTMLButtonElement;
  } | null>(null);
  const selected = detail && files.find(({ id }) => id === detail.id);
  return (
    <>
      {notice && (
        <p className="draft-attachment-note">
          {notice.kind === "refused" && <DraftFileIcon name="failure" />}
          <span>{draftFileNotice(notice, language)}</span>
        </p>
      )}
      {files.length > 0 && (
        <ul
          ref={list}
          className="draft-attachments"
          aria-label={thread ? label.replyFiles : label.messageFiles}
        >
          {files.map((file, index) => (
            <AttachmentTile
              imageAccount={imageAccount}
              key={file.id}
              file={file}
              language={language}
              online={online}
              disabled={disabled}
              holdId={holdId}
              open={(button) => setDetail({ id: file.id, button })}
              remove={async (trigger) => {
                const input = field.current;
                const restore = document.activeElement === trigger;
                const adjacent = files[index + 1]?.id ?? files[index - 1]?.id;
                if (!(await remove(file)) || !restore || !input) return;
                requestAnimationFrame(() => {
                  if (
                    field.current !== input ||
                    !input.isConnected ||
                    (document.activeElement !== trigger &&
                      document.activeElement !== document.body)
                  )
                    return;
                  const tile = adjacent
                    ? list.current?.querySelector(
                        `[data-draft-file="${adjacent}"]`,
                      )
                    : undefined;
                  const button = tile?.querySelector<HTMLButtonElement>(
                    "button.draft-attachment__name, button.draft-attachment__remove",
                  );
                  (button || input).focus({ preventScroll: true });
                });
              }}
              retry={() => retry(file)}
            />
          ))}
        </ul>
      )}
      {detail && selected && (
        <DraftFileDetails
          file={selected}
          from={detail.button}
          language={language}
          close={() => setDetail(null)}
        />
      )}
    </>
  );
}
