import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ResponseError } from "../../vendor/mattermost/index.js";
import type { EntryLanguage } from "../entry/language.ts";
import type { LocalPost } from "../mattermost/local-history.ts";
import { createOriginalObservations } from "../mattermost/observed-original.ts";
import { ChannelTimeline } from "./ChannelTimeline.tsx";
import type { ReaderConnection } from "./PdfReader.tsx";
import {
  AttachmentWindow,
  useAttachmentWindow,
} from "./PublishedAttachments.tsx";
import type { PdfDocument } from "./pdf-layout.ts";
import type { PublishedFile } from "./post-attachment-cards.ts";
import { useWorkspaceBack } from "./use-workspace-back.ts";
import "./workspace-dom.test-utils.ts";

const a = "a".repeat(26),
  b = "b".repeat(26),
  c = "c".repeat(26);
const room = "k".repeat(26);
const end = { kind: "end" } as const;
function message(attachments: LocalPost["attachments"], index = 0): LocalPost {
  return {
    id: `${index}`.padStart(26, "p"),
    channelId: room,
    userId: "u".repeat(26),
    rootId: null,
    createAt: index,
    updateAt: index,
    editAt: 0,
    message: "",
    messageSource: null,
    hashtags: "",
    isPinned: false,
    type: "",
    attachments,
  };
}
function Timeline({
  rows,
  connected,
  scope,
  owner,
  language,
}: {
  rows: LocalPost[];
  connected: boolean;
  scope: string;
  owner: Pick<
    Parameters<typeof useAttachmentWindow>[0],
    "connection" | "sessionIssue"
  >;
  language: EntryLanguage;
}) {
  const files = useAttachmentWindow(
    { ...owner, online: connected },
    scope,
    "# General",
  );
  useWorkspaceBack(Boolean(files.selected), null);
  return (
    <AttachmentWindow value={files}>
      <ChannelTimeline
        channelId={room}
        page={{
          posts: rows,
          older: end,
          newer: end,
          firstInaccessiblePostTime: 0,
        }}
        locale={language}
        timeZone="UTC"
        author={() => undefined}
        offline={!connected}
      />
    </AttachmentWindow>
  );
}
function setup(
  posts: LocalPost[],
  language: EntryLanguage = "en",
  online = true,
  reader: ReaderConnection = {
    observeOriginal: vi.fn(),
    openCachedPdf: vi.fn(),
  },
) {
  const readPostFiles =
    vi.fn<
      (
        _room: string,
        _post: string,
        _signal?: AbortSignal,
      ) => Promise<PublishedFile[]>
    >();
  const sessionIssue = vi.fn();
  const connection = { readPostFiles, ...reader };
  const owner = { connection, sessionIssue };
  const result = render(
    <Timeline
      owner={owner}
      language={language}
      rows={posts}
      connected={online}
      scope="first"
    />,
  );
  return {
    readPostFiles,
    sessionIssue,
    change: (
      rows: LocalPost[],
      connected = online,
      scope = "first",
      newReader?: ReaderConnection,
    ) =>
      result.rerender(
        <Timeline
          owner={
            newReader
              ? { connection: { readPostFiles, ...newReader }, sessionIssue }
              : owner
          }
          language={language}
          rows={rows}
          connected={connected}
          scope={scope}
        />,
      ),
  };
}
beforeEach(() => {
  // jsdom has no layout. The real WebViews check visibility and focus independently.
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockImplementation(
    () => [new DOMRect(0, 0, 100, 30)] as unknown as DOMRectList,
  );
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

test("renders only server-observed cards, orders by identity, and restores the chosen duplicate offline", async () => {
  const post = message({
    fileIds: [b, a],
    files: [
      { id: a, name: "same.pdf", size: 1024, mimeType: "application/pdf" },
      {
        id: c,
        name: "photo.png",
        mimeType: "image/png",
        width: 20,
        height: 30,
      },
      { id: b, name: "same.pdf", size: 0, archived: true },
    ],
  });
  const f = setup([post], "ru", false);
  const cards = screen.getAllByRole("button", { name: /Открыть вложение/ });
  expect(cards.map((el) => el.dataset.fileId)).toEqual([b, a, c]);
  expect(cards[0].getAttribute("aria-label")).toContain("0 Б, В архиве");
  fireEvent.click(cards[1]);
  const modal = screen.getByRole("dialog", { name: "same.pdf" });
  expect(within(modal).getByText("1 КБ")).toBeTruthy();
  expect(within(modal).getByText("PDF")).toBeTruthy();
  const close = within(modal).getByRole("button", { name: "Закрыть" });
  expect(document.activeElement).toBe(close);
  fireEvent.keyDown(close, { key: "Escape" });
  await waitFor(() => expect(document.activeElement).toBe(cards[1]));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(f.readPostFiles).not.toHaveBeenCalled();
});

test("60 file-only posts do not fetch before activation and the open reads only the requested file", async () => {
  const rows = Array.from({ length: 60 }, (_, i) =>
    message({ fileIds: [a, b] }, i),
  );
  const f = setup(rows);
  expect(
    screen.getAllByRole("button", { name: /Open attachment/ }),
  ).toHaveLength(120);
  expect(f.readPostFiles).not.toHaveBeenCalled();
  f.readPostFiles.mockResolvedValueOnce([
    { id: b, name: "two.txt" },
    { id: a, name: "first.pdf" },
  ]);
  const trigger = screen.getAllByRole("button", {
    name: "Open attachment 1, details on server",
  })[0];
  fireEvent.click(trigger);
  expect(await screen.findByRole("dialog", { name: "first.pdf" })).toBeTruthy();
  expect(f.readPostFiles).toHaveBeenCalledTimes(1);
  expect(f.readPostFiles).toHaveBeenCalledWith(
    room,
    trigger.closest("article")?.dataset.postId,
    expect.any(AbortSignal),
  );
  expect(screen.queryByText("two.txt")).toBeNull();
});

test("a newer redaction erases the open file, returns to the row, and cannot resurrect it after refresh", async () => {
  const post = message({ fileIds: [a] });
  const f = setup([post], "ru");
  let done!: (value: PublishedFile[]) => void;
  f.readPostFiles.mockReturnValueOnce(
    new Promise((resolve) => {
      done = resolve;
    }),
  );
  const button = screen.getByRole("button", { name: /Открыть вложение/ });
  fireEvent.click(button);
  const observed = f.readPostFiles.mock.calls[0][2];
  const row = button.closest("article");
  f.change([
    message({
      redactedFileCount: 2,
      fileIds: [a],
      files: [{ id: a, name: "redacted.txt" }],
    }),
  ]);
  expect(screen.getByText("2 скрытых вложения")).toBeTruthy();
  expect(screen.queryByText("redacted.txt")).toBeNull();
  expect(observed?.aborted).toBe(true);
  expect(screen.queryByRole("dialog")).toBeNull();
  await act(async () => done([{ id: a, name: "earlier.txt" }]));
  expect(screen.queryByText("earlier.txt")).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(row));
  f.change([post]);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(f.readPostFiles).toHaveBeenCalledTimes(1);
});

test("distinguishes missing, forbidden, retryable errors and offline metadata", async () => {
  const post = message({ fileIds: [a] });
  const f = setup([post], "en", false);
  const trigger = () => screen.getByRole("button", { name: /Open attachment/ });
  fireEvent.click(trigger());
  expect(
    screen.getByText("File details aren’t saved on this device."),
  ).toBeTruthy();
  expect(f.readPostFiles).not.toHaveBeenCalled();
  f.change([post], true);
  expect(f.readPostFiles).not.toHaveBeenCalled();
  f.readPostFiles.mockRejectedValueOnce(new TypeError("network"));
  fireEvent.click(screen.getByRole("button", { name: "Load details" }));
  expect(await screen.findByText("Couldn’t load file details.")).toBeTruthy();
  f.readPostFiles.mockResolvedValueOnce([]);
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText("File details are unavailable.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  f.readPostFiles.mockRejectedValueOnce(
    new ResponseError(new Response(null, { status: 403 })),
  );
  fireEvent.click(trigger());
  expect(
    await screen.findByText("You don’t have access to this file."),
  ).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  f.readPostFiles.mockRejectedValueOnce(
    new ResponseError(new Response(null, { status: 404 })),
  );
  fireEvent.click(trigger());
  expect(
    await screen.findByText("The message or file is no longer on the server."),
  ).toBeTruthy();
  expect(f.readPostFiles).toHaveBeenCalledTimes(4);
});

test("ignores an old selection after another card or account has taken focus", async () => {
  const post = message({ fileIds: [a, b] });
  const f = setup([post]);
  let done!: (value: PublishedFile[]) => void;
  f.readPostFiles.mockReturnValueOnce(
    new Promise((resolve) => {
      done = resolve;
    }),
  );
  fireEvent.click(screen.getByRole("button", { name: /Open attachment 1/ }));
  const one = f.readPostFiles.mock.calls[0][2];
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  f.readPostFiles.mockResolvedValueOnce([{ id: b, name: "second.txt" }]);
  fireEvent.click(screen.getByRole("button", { name: /Open attachment 2/ }));
  const dialog = await screen.findByRole("dialog", { name: "second.txt" });
  await act(async () => done([{ id: a, name: "old.txt" }]));
  expect(one?.aborted).toBe(true);
  expect(screen.queryByText("old.txt")).toBeNull();
  expect(document.activeElement).toBe(
    within(dialog).getByRole("button", { name: "Close" }),
  );
  f.change([post], true, "other-account");
  expect(screen.queryByRole("dialog")).toBeNull();
  await act(async () => {});
  expect(document.activeElement).toBe(document.body);
});

test("cancelling an in-flight metadata read keeps the dialog open and discards its late response", async () => {
  const f = setup([message({ fileIds: [a] })]);
  let deliver!: (files: PublishedFile[]) => void;
  f.readPostFiles.mockReturnValueOnce(
    new Promise((resolve) => {
      deliver = resolve;
    }),
  );
  fireEvent.click(
    screen.getByRole("button", {
      name: "Open attachment 1, details on server",
    }),
  );
  const signal = f.readPostFiles.mock.calls[0][2];
  fireEvent.click(screen.getByRole("button", { name: "Cancel request" }));
  expect(signal?.aborted).toBe(true);
  await act(async () => deliver([{ id: a, name: "obsolete" }]));
  expect(screen.queryByText("obsolete")).toBeNull();
  f.readPostFiles.mockResolvedValueOnce([
    { id: a, name: "report", mimeType: "text/plain" },
  ]);
  fireEvent.click(screen.getByRole("button", { name: "Load details" }));
  const details = await screen.findByRole("dialog", { name: "report" });
  expect(within(details).getByText("text/plain")).toBeTruthy();
  f.change([message({ fileIds: [a] })], false);
  expect(screen.getByRole("dialog", { name: "report" })).toBeTruthy();
});

test("announces the server-details cue in the language of an unnamed attachment", () => {
  setup([message({ fileIds: [a] })], "ru");
  expect(
    screen.getByRole("button", {
      name: "Открыть вложение 1, сведения на сервере",
    }),
  ).toBeTruthy();
});
const pdf = () =>
  message({
    fileIds: [a],
    files: [{ id: a, name: "Roadmap.pdf", extension: "PDF" }],
  });
const pdfTrigger = () =>
  screen.getByRole("button", { name: /Open attachment Roadmap/ });
function readerFixture(present: () => Promise<boolean>) {
  const doc: PdfDocument = {
    pages: 4,
    readPageSize: vi.fn(),
    readPage: vi.fn(),
    renderPageRegion: vi.fn(),
    close: vi.fn().mockResolvedValue(undefined),
  };
  const acquire = vi
    .fn<Parameters<typeof createOriginalObservations>[1]>()
    .mockResolvedValue({ status: "ready", size: 12n });
  const observations = createOriginalObservations(present, acquire);
  const connection = {
    observeOriginal: observations.observe,
    openCachedPdf: vi
      .fn<ReaderConnection["openCachedPdf"]>()
      .mockResolvedValue(doc),
    saveCachedAttachment: vi
      .fn<NonNullable<ReaderConnection["saveCachedAttachment"]>>()
      .mockResolvedValue("saved"),
  };
  return { connection, acquire, doc };
}

test("a cold offline cached PDF opens from its actual timeline card, offers a local save, and restores focus", async () => {
  const r = readerFixture(async () => true);
  setup([pdf()], "en", false, r.connection);
  const trigger = pdfTrigger();
  fireEvent.click(trigger);
  const documentPane = await screen.findByRole("document", {
    name: /Pages of/,
  });
  expect(document.activeElement).toBe(documentPane);
  expect(screen.getByRole("dialog", { name: "Roadmap.pdf" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Save file…" }));
  await waitFor(() =>
    expect(r.connection.saveCachedAttachment).toHaveBeenCalledWith(
      a,
      "Roadmap.pdf",
      expect.any(AbortSignal),
    ),
  );
  fireEvent.keyDown(documentPane, { key: "Escape" });
  await waitFor(() => expect(document.activeElement).toBe(trigger));
  expect(r.acquire).not.toHaveBeenCalled();
  expect(r.doc.close).toHaveBeenCalledTimes(1);
});
test("returning online after an offline miss waits for a click", async () => {
  const r = readerFixture(async () => false);
  const ui = setup([pdf()], "en", false, r.connection);
  fireEvent.click(pdfTrigger());
  await screen.findByText("Reconnect to get the file.");
  ui.change([pdf()], true);
  expect(r.acquire).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByRole("button", { name: "Get file" }));
  await screen.findByRole("document", { name: /Pages of/ });
  expect(r.acquire).toHaveBeenCalledTimes(1);
});
test("an online miss starts once, closing detaches, and reopening reuses the in-flight account transfer", async () => {
  const r = readerFixture(async () => false);
  let finish!: (value: { status: "ready"; size: bigint }) => void;
  r.acquire.mockImplementationOnce(
    () =>
      new Promise((done) => {
        finish = done;
      }),
  );
  setup([pdf()], "en", true, r.connection);
  fireEvent.click(pdfTrigger());
  await screen.findByRole("button", { name: /Cancel download of/ });
  expect(r.acquire).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  fireEvent.click(pdfTrigger());
  await screen.findByRole("button", { name: /Cancel download of/ });
  expect(r.acquire).toHaveBeenCalledTimes(1);
  const close = screen.getByRole("button", { name: "Close" });
  close.focus();
  await act(async () => finish({ status: "ready", size: 12n }));
  await screen.findByRole("document", { name: /Pages of/ });
  expect(document.activeElement).toBe(close);
});
test("a late document open after redaction closes the native handle without painting or exposing the title", async () => {
  const r = readerFixture(async () => true);
  let publish!: (doc: PdfDocument) => void;
  r.connection.openCachedPdf.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        publish = resolve;
      }),
  );
  const ui = setup([pdf()], "en", false, r.connection);
  fireEvent.click(pdfTrigger());
  await waitFor(() =>
    expect(r.connection.openCachedPdf).toHaveBeenCalledTimes(1),
  );
  ui.change([message({ redactedFileCount: 1 })]);
  await act(async () => publish(r.doc));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByText("Roadmap.pdf")).toBeNull();
  expect(r.doc.close).toHaveBeenCalledTimes(1);
  expect(r.doc.renderPageRegion).not.toHaveBeenCalled();
});

test("replacing the account closes the open PDF even when the address and file ID match", async () => {
  const old = readerFixture(async () => true);
  const next = readerFixture(async () => true);
  const ui = setup([pdf()], "en", false, old.connection);
  fireEvent.click(pdfTrigger());
  await screen.findByRole("document", { name: /Pages of/ });
  ui.change([pdf()], false, "first", next.connection);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(old.doc.close).toHaveBeenCalledTimes(1);
  expect(next.connection.openCachedPdf).not.toHaveBeenCalled();
  fireEvent.click(pdfTrigger());
  await screen.findByRole("document", { name: /Pages of/ });
  expect(next.connection.openCachedPdf).toHaveBeenCalledExactlyOnceWith(a);
});

test("cancelling a transfer keeps the file missing and retries only on explicit action", async () => {
  const r = readerFixture(async () => false);
  let signal: AbortSignal | undefined;
  r.acquire.mockImplementationOnce(
    (_file, options) =>
      new Promise((resolve) => {
        signal = options.signal;
        options.onProgress?.({ writtenBytes: 25n, totalBytes: 100n });
        signal?.addEventListener(
          "abort",
          () => resolve({ status: "cancelled" }),
          { once: true },
        );
      }),
  );
  setup([pdf()], "en", true, r.connection);
  fireEvent.click(pdfTrigger());
  const cancel = await screen.findByRole("button", {
    name: /Cancel download of/,
  });
  expect(document.activeElement).toBe(cancel);
  expect(screen.getByRole("progressbar").getAttribute("value")).toBe("25");
  fireEvent.click(cancel);
  const retry = await screen.findByRole("button", { name: "Try again" });
  expect(signal?.aborted).toBe(true);
  expect(r.acquire).toHaveBeenCalledTimes(1);
  expect(r.connection.openCachedPdf).not.toHaveBeenCalled();
  fireEvent.click(retry);
  await screen.findByRole("document", { name: /Pages of/ });
  expect(r.acquire).toHaveBeenCalledTimes(2);
});

test("an Android viewer policy refusal leaves the cached document open", async () => {
  const r = readerFixture(async () => true);
  const openOriginalInViewer = vi
    .fn()
    .mockRejectedValue({ kind: "mobile_download_disabled" });
  setup([pdf()], "en", true, {
    ...r.connection,
    saveCachedAttachment: undefined,
    openOriginalInViewer,
  });
  fireEvent.click(pdfTrigger());
  const doc = await screen.findByRole("document", { name: /Pages of/ });
  fireEvent.click(screen.getByRole("button", { name: "Open in another app" }));
  await screen.findByText(
    "The server does not allow opening this file in another app.",
  );
  expect(openOriginalInViewer).toHaveBeenCalledExactlyOnceWith(
    pdf().id,
    a,
    expect.any(AbortSignal),
  );
  expect(doc.isConnected).toBe(true);
  expect(r.doc.close).not.toHaveBeenCalled();
});
