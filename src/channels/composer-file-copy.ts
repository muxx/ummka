import type { EntryLanguage } from "../entry/language.ts";
import type {
  DraftFile,
  DraftFileAnnouncement,
  DraftNotice,
} from "./composer-file-workspace.ts";
import { attachmentCopy, attachmentSize } from "./post-attachment-cards.ts";

export const composerFileCopy = {
  ru: {
    attach: "Прикрепить файл",
    messageFiles: "Файлы сообщения",
    replyFiles: "Файлы ответа",
    uploading: "Загружается",
    processing: "Обработка",
    ready: "Загружен",
    unknownName: "Файл",
    unknownDetails: "Сведения не загружены",
    removeUnknown: "Убрать файл без сведений",
    waiting: "Ждём загрузку файлов",
    failed: "Файл не загрузился",
    notStarted: "Загрузка не началась",
    syncFailed: "Не удалось прочитать состояние файлов",
    syncFirstFailed: "Файлы выбраны, состояние не прочитано",
    check: "Проверить",
    checking: "Проверяем…",
    checkName: "Проверить состояние файлов, без повторной загрузки",
    waitAnnouncement: "Отправка — когда файлы загрузятся.",
    failureAnnouncement: "Файл не загрузился. Повторите его или уберите.",
    retry: "Повторить",
    retryName: (name: string) => `Повторить загрузку ${name}`,
    retryOffline: "Повторить можно, когда будет связь",
    remove: (name: string) => `Убрать файл ${name}`,
    cancel: (name: string) => `Отменить загрузку ${name}`,
    uploadLabel: (name: string) => `Загрузка «${name}»`,
    refused: "Не удалось прикрепить некоторые файлы.",
    failure: "Не удалось загрузить файл",
    transport: "Не загрузился: связь прервалась",
    denied: "Нет права загружать файлы в этот канал",
    policy: "Не удалось проверить разрешение на загрузку",
    missing: "Исходный файл больше не читается. Прикрепите его снова",
    emptySource: "Исходный файл пуст",
    empty: (name: string) => `Файл «${name}» пуст. Он не прикреплён.`,
    tooLarge: (name: string, limit: string) =>
      `Файл «${name}» больше ${limit}: столько принимает сервер. Он не прикреплён.`,
    full: "В сообщении уже 10 файлов.",
    tooMany: (name: string) =>
      `Файл «${name}» не прикреплён. В сообщение помещается 10 файлов.`,
    unavailable: "Не удалось открыть вложения.",
    badSource: "Выбранный файл недоступен.",
    finished: (names: string, count: number) =>
      count === 1 ? `Файл ${names} загружен.` : `Файлы ${names} загружены.`,
    removed: (names: string) => `Файл ${names} убран.`,
    cancelled: (names: string) => `Загрузка ${names} отменена.`,
    failedName: (name: string, cause: string, place = "") =>
      `«${name}»${place ? ` (${place})` : ""}. ${cause}.`,
    place: (name: string, thread: boolean) =>
      thread ? `тред в «${name}»` : `канал «${name}»`,
    quote: (name: string) => `«${name}»`,
  },
  en: {
    attach: "Attach a file",
    messageFiles: "Message files",
    replyFiles: "Reply files",
    uploading: "Uploading",
    processing: "Processing",
    ready: "Uploaded",
    unknownName: "File",
    unknownDetails: "Details not loaded",
    removeUnknown: "Remove file without details",
    waiting: "Waiting for files to upload",
    failed: "A file didn’t upload",
    notStarted: "Upload didn’t start",
    syncFailed: "Couldn’t read attachment status",
    syncFirstFailed: "Files selected, status not read",
    check: "Check",
    checking: "Checking…",
    checkName: "Check attachment status, without uploading again",
    waitAnnouncement:
      "You can send the message once the files finish uploading.",
    failureAnnouncement: "A file didn’t upload. Retry or remove it.",
    retry: "Retry",
    retryName: (name: string) => `Retry uploading ${name}`,
    retryOffline: "Reconnect to retry",
    remove: (name: string) => `Remove ${name}`,
    cancel: (name: string) => `Cancel uploading ${name}`,
    uploadLabel: (name: string) => `Uploading ${name}`,
    refused: "Some files weren’t attached.",
    failure: "The file didn’t upload",
    transport: "Upload failed: connection lost",
    denied: "You can’t upload files to this channel",
    policy: "Couldn’t check permission to upload",
    missing: "The original file can’t be read. Attach it again",
    emptySource: "The original file is empty",
    empty: (name: string) => `“${name}” is empty. It wasn’t attached.`,
    tooLarge: (name: string, limit: string) =>
      `“${name}” exceeds the server’s ${limit} limit. It wasn’t attached.`,
    full: "This message already has 10 files.",
    tooMany: (name: string) =>
      `“${name}” wasn’t attached. Each message can have up to 10 files.`,
    unavailable: "Couldn’t open the attachments.",
    badSource: "The selected file is unavailable.",
    finished: (names: string, count: number) =>
      count === 1 ? `${names} uploaded.` : `Files ${names} uploaded.`,
    removed: (names: string) => `${names} removed.`,
    cancelled: (names: string) => `Cancelled uploading ${names}.`,
    failedName: (name: string, cause: string, place = "") =>
      `“${name}”${place ? ` (${place})` : ""}. ${cause}.`,
    place: (name: string, thread: boolean) =>
      thread ? `thread in ${name}` : `channel ${name}`,
    quote: (name: string) => `“${name}”`,
  },
} as const;

export function draftFileSize(bytes: string, language: EntryLanguage) {
  const count = Number(bytes);
  return count < 1024
    ? `${count} ${attachmentCopy[language].units[0]}`
    : attachmentSize(count, language);
}

export function draftFileName(file: DraftFile) {
  return file.upload.kind === "ready" ? file.upload.name : file.document.name;
}

export function draftFileFailure(file: DraftFile, language: EntryLanguage) {
  const copy = composerFileCopy[language];
  if (file.upload.kind === "selected") return copy.notStarted;
  if (file.upload.kind !== "failed") return copy.failure;
  switch (file.upload.failure.kind) {
    case "transport":
      return copy.transport;
    case "permissionDenied":
      return copy.denied;
    case "policyUnavailable":
      return copy.policy;
    case "empty":
      return copy.emptySource;
    case "sourceUnavailable":
      return copy.missing;
    default:
      return copy.failure;
  }
}

export function draftFileNotice(notice: DraftNotice, language: EntryLanguage) {
  const copy = composerFileCopy[language];
  if (notice.kind === "unavailable") return copy.unavailable;
  return notice.files
    .map((file) => {
      switch (file.kind) {
        case "empty":
          return copy.empty(file.document.name);
        case "tooLarge":
          return copy.tooLarge(
            file.document.name,
            draftFileSize(notice.limit, language),
          );
        case "full":
          return copy.full;
        case "limitReached":
          return copy.tooMany(file.document.name);
        default:
          return copy.badSource;
      }
    })
    .join(" ");
}

export function draftFileAnnouncement(
  notice: DraftFileAnnouncement,
  language: EntryLanguage,
  place?: string,
) {
  const copy = composerFileCopy[language];
  const failures = (files: DraftFile[]) =>
    files
      .map((file) =>
        copy.failedName(
          draftFileName(file),
          draftFileFailure(file, language),
          place,
        ),
      )
      .join(" ");
  const names = (files: DraftFile[]) =>
    files.map((file) => copy.quote(draftFileName(file))).join(", ");
  if (notice.kind === "mixed")
    return `${copy.finished(names(notice.ready), notice.ready.length)} ${failures(notice.failed)}`;
  if (!("files" in notice)) return copy[notice.kind];
  if (notice.kind === "failed") return failures(notice.files);
  if (notice.kind === "ready")
    return copy.finished(names(notice.files), notice.files.length);
  return copy[notice.kind](names(notice.files));
}
