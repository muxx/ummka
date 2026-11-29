import {
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { isMobile } from "../build-platform.ts";
import type { EntryLanguage } from "../entry/language.ts";
import type { SidebarPreferences } from "../mattermost/workspace-preferences.ts";
import {
  type ComposerEmojiAccount,
  ComposerEmojiPicker,
} from "./ComposerEmojiPicker.tsx";
import {
  ComposerFormatRow,
  ComposerPreview,
  ComposerToolButtons,
  composerLinkLabel,
} from "./ComposerTools.tsx";
import { composerEnter } from "./composer-enter.ts";
import {
  composerFileCopy,
  draftFileAnnouncement,
  draftFileName,
} from "./composer-file-copy.ts";
import {
  type ComposerDraftFiles,
  isFileTransferring,
} from "./composer-file-workspace.ts";
import { DraftAttachmentList, DraftFileIcon } from "./DraftAttachmentList.tsx";
import { DraftPostConfirmation } from "./DraftPostConfirmation.tsx";
import {
  draftActionFeedback,
  feedbackForDraft,
} from "./draft-action-feedback.ts";
import { draftCopy } from "./draft-copy.ts";
import { openVisibleDraft, type VisibleDraft } from "./open-visible-draft.ts";
import { PendingCommandActions } from "./PendingCommandActions.tsx";
import { useComposerTools } from "./use-composer-tools.ts";
import { type DraftSendContext, useDraftSend } from "./use-draft-send.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { workspaceFailure } from "./workspace-data.ts";
import "./draft.css";

export type DraftSelection = [number, number, "forward" | "backward" | "none"];

type FieldProps = {
  attachments?: ComposerDraftFiles;
  editLast?: (field: HTMLTextAreaElement) => boolean;
  upload?: ReturnType<
    typeof import("./channel-upload-policy.ts").channelUploadCapability
  >;
  selections?: Map<string, DraftSelection>;
  language: EntryLanguage;
  sendContext: DraftSendContext;
  conversation: { name: string; direct: boolean };
  keys: SidebarPreferences["composerKeys"];
  online: boolean;
  label: string;
  fieldRef: RefObject<HTMLTextAreaElement | null>;
  sessionIssue: (issue: "session" | "unauthorized") => void;
};
type DraftOwner = {
  connection: Pick<
    WorkspaceConnection,
    "readDraft" | "saveDraft" | "submitDraft" | "rid"
  > &
    ComposerEmojiAccount;
  channelId: string;
  rootId?: string;
};

type Props = DraftOwner &
  (
    | FieldProps
    | (Pick<FieldProps, "language" | "sessionIssue"> & {
        rootId: string;
        deletedRoot: true;
      })
  );

export function DraftComposer(props: Props) {
  return (
    <DraftPlace
      key={JSON.stringify([
        props.connection.rid,
        props.channelId,
        props.rootId,
      ])}
      {...props}
    />
  );
}

function DraftPlace({ connection, channelId, rootId, ...field }: Props) {
  const [attempt, setAttempt] = useState(0);
  const [switchedAt] = useState(() =>
    rootId === undefined ? performance.now() : undefined,
  );
  const [loaded, setLoaded] = useState<{
    attempt: number;
    value: VisibleDraft | "failed";
  } | null>(null);
  const result = loaded?.attempt === attempt ? loaded.value : null;
  const replyFocus = useRef<DraftSelection | undefined>(undefined);
  const retryButton = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (
      attempt &&
      result === "failed" &&
      document.activeElement === document.body
    )
      retryButton.current?.focus({ preventScroll: true });
  }, [attempt, result]);
  const { sessionIssue } = field;
  useEffect(() => {
    let visible = true;
    const lease = openVisibleDraft(connection, { channelId, rootId });
    void lease.opened.then(
      (editor) => {
        if (!visible) return;
        setLoaded({ attempt, value: editor });
        if (lease.reused) void editor.refresh().catch(() => {});
      },
      (error: unknown) => {
        if (!visible) return;
        const issue = workspaceFailure(error, "storage");
        if (issue === "session" || issue === "unauthorized")
          sessionIssue(issue);
        else setLoaded({ attempt, value: "failed" });
      },
    );
    return () => {
      visible = false;
      lease.close();
    };
  }, [connection, channelId, rootId, attempt, sessionIssue]);
  const copy = draftCopy[field.language];
  if (result && result !== "failed") {
    if ("deletedRoot" in field)
      return (
        <DeletedReplyField
          editor={result}
          language={field.language}
          replyFocus={replyFocus}
        />
      );
    return (
      <DraftField
        editor={result}
        emojiAccount={connection}
        channelId={channelId}
        switchedAt={switchedAt}
        afterRetry={attempt > 0}
        replyFocus={rootId ? replyFocus : undefined}
        {...field}
      />
    );
  }
  return (
    <div
      className="workspace-notice"
      role={result === "failed" ? "alert" : "status"}
    >
      {result === "failed" ? copy.loadFailed : copy.loading}
      {result === "failed" && (
        <button
          ref={retryButton}
          type="button"
          onClick={() => {
            setAttempt((n) => n + 1);
          }}
        >
          {copy.retry}
        </button>
      )}
    </div>
  );
}

function DraftField({
  editor,
  emojiAccount,
  attachments,
  editLast,
  upload,
  channelId,
  selections,
  afterRetry,
  fieldRef,
  label,
  language,
  online,
  sessionIssue,
  sendContext,
  conversation,
  keys,
  switchedAt,
  replyFocus,
}: FieldProps & {
  editor: VisibleDraft;
  emojiAccount: ComposerEmojiAccount;
  channelId: string;
  afterRetry: boolean;
  switchedAt: number | undefined;
  replyFocus?: RefObject<DraftSelection | undefined>;
}) {
  const [state, setState] = useState(editor.getSnapshot);
  useLayoutEffect(() => {
    // Subscribe before autofocus so queued keystrokes update the controlled field immediately.
    const refresh = () => setState(editor.getSnapshot());
    const unsubscribe = editor.subscribe(refresh);
    refresh();
    return unsubscribe;
  }, [editor]);
  const [announcement, setAnnouncement] = useState("");
  const [fileAnnouncement, setFileAnnouncement] = useState<{
    message: string;
    turn: number;
  } | null>(null);
  const announceFile = useCallback((message: string) => {
    setFileAnnouncement((previous) => ({
      message,
      turn: (previous?.turn ?? 0) + 1,
    }));
  }, []);
  const files = useSyncExternalStore(
    attachments?.subscribe ?? ignoreFileUpdates,
    attachments?.snapshot ?? noFiles,
  );
  const checkButton = useRef<HTMLButtonElement>(null);
  const [focusRequest, requestFocus] = useState(afterRetry ? 1 : 0);
  const retryButton = useRef<HTMLButtonElement>(null);
  const id = useId();
  const copy = draftCopy[language];
  const [sendError, setSendError] = useState("");
  const sending = useDraftSend(
    editor,
    sendContext,
    online,
    fieldRef,
    sessionIssue,
    (error) => {
      if (error === "mention_policy_unavailable") {
        setSendError(copy.mentionPolicy);
        return;
      }
      const issue = workspaceFailure(error, "network");
      if (issue === "session" || issue === "unauthorized") sessionIssue(issue);
      else setSendError(copy.sendFailed);
    },
  );
  const feedback = feedbackForDraft(
    sending.feedback,
    state.message === state.stored.message && !state.conflict
      ? state.stored.revision
      : null,
  );
  const answer = feedback?.kind === "command" ? feedback.answer : null;
  const unknown =
    answer?.kind === "answered" &&
    answer.result.kind === "unknownCommand" &&
    answer.settlement === "saved"
      ? answer.draft
      : null;
  const textRevision =
    unknown?.revision &&
    unknown.revision === state.stored.revision &&
    state.message === unknown.message &&
    !state.conflict
      ? unknown.revision
      : null;
  const pending =
    state.stored.commandPending && state.message === state.stored.message;
  const resultText =
    feedback && (!pending || answer?.kind === "answered")
      ? draftActionFeedback(feedback, language)
      : "";
  const labelSend = state.message.startsWith("/") ? copy.command : copy.send;
  const fileCopy = composerFileCopy[language];
  const blockedByFiles = fileSendBlock(files);
  const blockReason = blockedByFiles && fileCopy[blockedByFiles];
  const fileStateId = `${id}-file-state`;
  const holdId = files?.syncFailed ? fileStateId : undefined;
  function submit(amended?: string, textRevision?: string) {
    setSendError("");
    const block = fileSendBlock(attachments?.snapshot());
    if (block) {
      announceFile(
        block === "waiting"
          ? fileCopy.waitAnnouncement
          : block === "failed"
            ? fileCopy.failureAnnouncement
            : fileCopy[block],
      );
      return;
    }
    const stageFiles = attachments?.prepareSubmission();
    void sending.begin(amended, textRevision, stageFiles);
  }
  function changeMessage(message: string) {
    setSendError("");
    sending.clearFeedback();
    editor.edit(message);
  }
  const readyFiles = (files?.files ?? []).flatMap((file) =>
    file.upload.kind === "ready"
      ? [
          {
            id: file.upload.id,
            name: draftFileName(file),
            image: file.document.mimeType?.startsWith("image/"),
          },
        ]
      : [],
  );
  const toolsDisabled = sending.busy || Boolean(pending) || state.conflict;
  const tools = useComposerTools({
    field: fieldRef,
    message: state.message,
    change: changeMessage,
    disabled: toolsDisabled,
    readyFiles: readyFiles.length > 0,
    linkLabel: composerLinkLabel(language),
    submit: () => submit(),
  });
  useEffect(
    () =>
      attachments?.observe(conversation.name, {
        visible: () =>
          Boolean(
            fieldRef.current?.closest(".draft-box")?.getClientRects().length,
          ),
        notify: (notice) =>
          announceFile(draftFileAnnouncement(notice, language)),
        beforeResyncPublish() {
          if (
            checkButton.current &&
            document.activeElement === checkButton.current
          )
            (fieldRef.current?.hidden
              ? tools.previewRef.current
              : fieldRef.current
            )?.focus({ preventScroll: true });
        },
      }),
    [
      attachments,
      conversation.name,
      fieldRef,
      language,
      announceFile,
      tools.previewRef,
    ],
  );
  const empty = !state.stored.message;
  const conflictTitle = !empty
    ? copy.changed
    : state.stored.clearedBySubmission
      ? copy.sent
      : copy.cleared;

  useLayoutEffect(() => {
    const field = fieldRef.current;
    if (!field) return;
    if (
      focusRequest &&
      retryButton.current &&
      document.activeElement === document.body
    ) {
      retryButton.current.focus({ preventScroll: true });
      return;
    }
    const pane = field.closest("main, aside");
    if (
      (focusRequest &&
        (document.activeElement === document.body ||
          document.activeElement === field)) ||
      (pane?.querySelector("h1, h2") === document.activeElement &&
        !(
          editor.location.rootId &&
          (isMobile || pane?.closest("[data-inbox-single]"))
        ) &&
        (field.closest(".channels-frame")?.clientWidth ?? 0) > 740)
    )
      field.focus({ preventScroll: true });
    const remembered = selections?.get(channelId);
    if (!focusRequest && remembered) field.setSelectionRange(...remembered);
    else field.setSelectionRange(field.value.length, field.value.length);
    return () => {
      const probe = document.documentElement.dataset;
      if (replyFocus && probe.openReplySelectionProbe !== undefined) {
        const draft = editor.getSnapshot();
        probe.openReplySelectionProbe +=
          JSON.stringify({
            phase: "cleanup",
            ms: Math.round(performance.now()),
            active:
              document.activeElement === field
                ? "field"
                : document.activeElement?.tagName,
            connected: field.isConnected,
            length: field.value.length,
            matchesDraft: field.value === draft.message,
            pendingDraft: draft.message !== draft.stored.message,
            range: [
              field.selectionStart,
              field.selectionEnd,
              field.selectionDirection,
            ],
          }) + "\n";
      }
      if (replyFocus)
        replyFocus.current =
          document.activeElement === field
            ? [
                field.selectionStart,
                field.selectionEnd,
                field.selectionDirection,
              ]
            : undefined;
      if (
        field.selectionStart === field.value.length &&
        field.selectionEnd === field.value.length
      ) {
        selections?.delete(channelId);
      } else {
        selections?.set(channelId, [
          field.selectionStart,
          field.selectionEnd,
          field.selectionDirection,
        ]);
      }
    };
  }, [channelId, fieldRef, focusRequest, selections, editor, replyFocus]);

  useEffect(() => {
    let visible = true;
    const refresh = async () => {
      void attachments?.resync();
      const before = editor.getSnapshot();
      try {
        await editor.refresh();
      } catch {
        return;
      }
      const after = editor.getSnapshot();
      if (
        visible &&
        !after.conflict &&
        before.stored.revision !== after.stored.revision &&
        before.message !== after.message
      )
        setAnnouncement(
          after.stored.clearedBySubmission ? copy.sent : copy.updated,
        );
    };
    const save = () => {
      void editor.flush().catch(() => {});
    };
    const visibility = () => {
      if (document.hidden) save();
      else void refresh();
    };
    window.addEventListener("focus", refresh);
    window.addEventListener("blur", save);
    window.addEventListener("pagehide", save);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      visible = false;
      window.removeEventListener("focus", refresh);
      window.removeEventListener("blur", save);
      window.removeEventListener("pagehide", save);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [editor, copy, attachments]);
  useEffect(() => {
    if (state.conflict) setAnnouncement(conflictTitle + ". " + copy.unsaved);
  }, [state.conflict, conflictTitle, copy.unsaved]);
  useEffect(() => {
    if (state.error === null) return;
    const issue = workspaceFailure(state.error, "storage");
    if (issue === "unauthorized" || issue === "session") sessionIssue(issue);
  }, [state.error, sessionIssue]);

  async function resolve(keep: boolean) {
    const field = fieldRef.current;
    try {
      if (keep) await editor.keepLocal(state.stored.revision);
      else await editor.takeStored(state.stored.revision);
    } catch {
      if (field?.isConnected && fieldRef.current === field)
        requestFocus((n) => n + 1);
      return;
    }
    if (
      editor.getSnapshot().conflict ||
      !field?.isConnected ||
      fieldRef.current !== field
    )
      return;
    requestFocus((n) => n + 1);
    setAnnouncement(keep ? copy.kept : copy.used);
  }

  async function retry() {
    const field = fieldRef.current;
    try {
      await editor.retryStorage();
    } catch {
      if (field?.isConnected && fieldRef.current === field)
        requestFocus((n) => n + 1);
      return;
    }
    if (
      editor.getSnapshot().error === null &&
      field?.isConnected &&
      fieldRef.current === field
    )
      requestFocus((n) => n + 1);
  }
  return (
    <div
      className="draft-wrap"
      data-thread-attachments={
        attachments && editor.location.rootId ? "" : undefined
      }
    >
      {state.conflict && (
        <fieldset className="draft-conflict">
          <legend>{conflictTitle}</legend>
          {!empty && (
            <>
              <label htmlFor={id + "-stored"}>{copy.stored}</label>
              <textarea
                id={id + "-stored"}
                className="draft-stored"
                rows={3}
                readOnly
                value={state.stored.message}
              />
            </>
          )}
          <p id={id + "-hint"}>
            {empty && copy.empty + " "}
            {copy.unsaved}
          </p>
          <div className="draft-actions">
            <button
              type="button"
              aria-describedby={id + "-hint"}
              onClick={() => void resolve(true)}
            >
              {empty ? copy.keepDraft : copy.keep}
            </button>
            <button
              type="button"
              aria-describedby={id + (empty ? "-hint" : "-stored")}
              onClick={() => void resolve(false)}
            >
              {empty ? copy.clear : copy.take}
            </button>
          </div>
        </fieldset>
      )}
      {state.error !== null && (
        <div className="workspace-notice" role="alert">
          {copy.saveFailed}
          <button type="button" ref={retryButton} onClick={() => void retry()}>
            {copy.retry}
          </button>
        </div>
      )}
      {sending.confirmation && (
        <DraftPostConfirmation
          language={language}
          conversation={conversation}
          confirmation={sending.confirmation}
          confirm={() => void sending.confirm()}
          cancel={sending.back}
        />
      )}
      {sending.runningCommand && (
        <p className="draft-announcement" role="status">
          {copy.runningCommand}
        </p>
      )}
      {resultText && (
        <div className="draft-feedback">
          {answer?.kind === "answered" &&
            answer.result.kind === "executed" &&
            answer.result.response.responseType === "ephemeral" && (
              <small>{copy.onlyYou}</small>
            )}
          <p role="status">{resultText}</p>
          {answer?.kind === "answered" &&
            answer.settlement === "storageUnavailable" && (
              <small>{copy.settlementFailed}</small>
            )}
          {textRevision !== null && (
            <button
              type="button"
              disabled={!online || sending.busy}
              onClick={() => submit(undefined, textRevision)}
            >
              {copy.asText}
            </button>
          )}
          {feedback && !pending && (
            <button
              type="button"
              onClick={() => {
                sending.clearFeedback();
                fieldRef.current?.focus({ preventScroll: true });
              }}
            >
              {copy.dismiss}
            </button>
          )}
        </div>
      )}
      {sendError && (
        <p role="alert" className="draft-submit-error">
          {sendError}
        </p>
      )}
      <div className="draft-box" onKeyDownCapture={tools.keyDown}>
        <ComposerFormatRow
          language={language}
          tools={tools}
          disabled={toolsDisabled}
        />
        <textarea
          ref={fieldRef}
          hidden={tools.preview}
          rows={1}
          aria-label={label}
          placeholder={label}
          readOnly={sending.runningCommand || Boolean(pending)}
          aria-describedby={state.conflict ? id + "-hint" : undefined}
          value={state.message}
          onKeyDown={(event) => {
            if (
              event.key === "ArrowUp" &&
              !event.repeat &&
              !event.altKey &&
              !event.ctrlKey &&
              !event.metaKey &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing &&
              !pending &&
              !state.conflict &&
              !sending.busy &&
              !event.currentTarget.value &&
              !attachments?.snapshot().files.length &&
              !attachments?.snapshot().busy &&
              !attachments?.snapshot().syncFailed &&
              event.currentTarget.getAttribute("aria-expanded") !== "true" &&
              editLast?.(event.currentTarget)
            ) {
              event.preventDefault();
              return;
            }
            const decision = composerEnter(event.nativeEvent, {
              message: event.currentTarget.value,
              caret: event.currentTarget.selectionStart,
              mobile: isMobile,
              preferences: keys,
              millisecondsSinceChannelSwitch:
                switchedAt === undefined
                  ? undefined
                  : performance.now() - switchedAt,
            });
            if (decision.kind === "native") return;
            event.preventDefault();
            if (decision.kind === "submit" && !pending)
              submit(decision.message);
          }}
          onChange={(event) => changeMessage(event.currentTarget.value)}
          onBlur={() => {
            void editor.flush().catch(() => {});
          }}
        />
        <ComposerPreview
          language={language}
          tools={tools}
          message={state.message}
          files={readyFiles}
          inThread={Boolean(editor.location.rootId)}
        />
        {attachments && files?.syncFailed && (
          <p className="draft-attachment-hold">
            <span id={holdId}>{fileCopy[files.syncFailed]}</span>
            <button
              ref={checkButton}
              className="draft-check-files"
              type="button"
              aria-label={fileCopy.checkName}
              aria-describedby={holdId}
              aria-busy={files.busy || undefined}
              aria-disabled={files.busy || undefined}
              onClick={(event) => {
                if (files.busy) return;
                event.currentTarget.focus({ preventScroll: true });
                void attachments.resync();
              }}
            >
              {files.busy ? fileCopy.checking : fileCopy.check}
            </button>
          </p>
        )}
        {!tools.preview && attachments && files && (
          <DraftAttachmentList
            language={language}
            thread={Boolean(editor.location.rootId)}
            online={online && upload?.kind === "allowed" && !files.denied}
            disabled={files.busy || Boolean(holdId) || sending.busy}
            holdId={holdId}
            files={files.files}
            notice={files.notice}
            field={fieldRef}
            remove={attachments.remove}
            retry={(file) =>
              upload?.kind === "allowed"
                ? attachments.retry(file, upload)
                : Promise.resolve(false)
            }
          />
        )}
        <div className="draft-send-row">
          <ComposerToolButtons
            language={language}
            tools={tools}
            disabled={toolsDisabled}
            attachment={
              attachments &&
              upload?.kind === "allowed" &&
              !files?.denied && (
                <button
                  className="draft-attach"
                  type="button"
                  aria-label={fileCopy.attach}
                  aria-describedby={holdId}
                  title={fileCopy.attach}
                  aria-disabled={
                    !online ||
                    files?.busy ||
                    Boolean(holdId) ||
                    sending.busy ||
                    Boolean(pending) ||
                    undefined
                  }
                  onClick={() => {
                    if (
                      !online ||
                      files?.busy ||
                      files?.syncFailed ||
                      sending.busy ||
                      pending
                    )
                      return;
                    setFileAnnouncement(null);
                    void attachments.choose(upload);
                  }}
                >
                  <DraftFileIcon name="attachment" />
                </button>
              )
            }
          />
          {blockedByFiles && !holdId && (
            <small id={fileStateId}>{blockReason}</small>
          )}
          {!online && <small>{copy.offline}</small>}
          <button
            className="draft-send"
            type="button"
            aria-label={labelSend}
            aria-describedby={blockedByFiles ? fileStateId : undefined}
            aria-disabled={Boolean(holdId) || undefined}
            title={labelSend}
            disabled={
              !holdId &&
              (!online ||
                sending.busy ||
                Boolean(pending) ||
                state.conflict ||
                Boolean(blockedByFiles) ||
                (!state.message.trim() && !files?.files.length))
            }
            onClick={() => submit()}
          >
            <SendIcon />
          </button>
        </div>
        {tools.emoji && (
          <ComposerEmojiPicker
            account={emojiAccount}
            anchor={tools.emoji.anchor}
            keyboard={tools.emoji.keyboard}
            language={language}
            close={tools.closeEmoji}
          />
        )}
      </div>
      {pending && !state.conflict && state.stored.revision && (
        <PendingCommandActions
          key={state.stored.revision}
          language={language}
          message={state.stored.message}
          known={answer?.kind === "answered"}
          interrupted={answer?.kind === "unconfirmed"}
          busy={sending.busy}
          online={online}
          act={(action) => {
            if (state.stored.revision)
              void sending.resolveAttempt(action, state.stored.revision);
          }}
        />
      )}
      <span className="draft-announcement" role="status">
        {announcement}
      </span>
      {attachments && (
        <span className="draft-announcement" role="status">
          {fileAnnouncement && (
            <span key={fileAnnouncement.turn}>{fileAnnouncement.message}</span>
          )}
        </span>
      )}
    </div>
  );
}

function DeletedReplyField({
  editor,
  language,
  replyFocus,
}: {
  editor: VisibleDraft;
  language: EntryLanguage;
  replyFocus: RefObject<DraftSelection | undefined>;
}) {
  const [message] = useState(() => editor.getSnapshot().message);
  const hint = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const copy = draftCopy[language];
  useLayoutEffect(() => {
    const selection = replyFocus.current;
    const probe = document.documentElement.dataset;
    function sample(phase: string) {
      if (probe.openReplySelectionProbe === undefined) return;
      const input = field.current;
      probe.openReplySelectionProbe +=
        JSON.stringify({
          phase,
          ms: Math.round(performance.now()),
          active:
            document.activeElement === input
              ? "field"
              : document.activeElement?.tagName,
          selection,
          length: input?.value.length,
          range: [
            input?.selectionStart,
            input?.selectionEnd,
            input?.selectionDirection,
          ],
        }) + "\n";
    }
    sample("beforeRestore");
    replyFocus.current = undefined;
    if (
      !selection ||
      !field.current ||
      document.activeElement !== document.body
    )
      return;
    field.current.focus({ preventScroll: true });
    field.current.setSelectionRange(...selection);
    sample("afterRestore");
  }, [replyFocus]);
  if (!message) return null;
  return (
    <div className="draft-wrap">
      <div className="draft-box">
        <textarea
          ref={field}
          rows={1}
          aria-label={copy.reply}
          aria-describedby={hint}
          readOnly
          value={message}
        />
        <div className="draft-send-row">
          <small id={hint}>{copy.deletedRoot}</small>
          <button
            className="draft-send"
            type="button"
            aria-label={copy.send}
            title={copy.deletedRoot}
            disabled
          >
            <SendIcon />
          </button>
        </div>
      </div>
    </div>
  );
}

function SendIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinejoin="round"
      strokeLinecap="round"
    >
      <path d="M3 4L21 12L3 20L6 12Z M6 12H20" />
    </svg>
  );
}

const noFiles = () => null;
const ignoreFileUpdates = () => () => {};

function fileSendBlock(
  files?: ReturnType<ComposerDraftFiles["snapshot"]> | null,
) {
  if (files?.syncFailed) return files.syncFailed;
  if (files?.busy || files?.files.some(isFileTransferring)) return "waiting";
  return files?.files.some(
    (file) => file.upload.kind === "failed" || file.upload.kind === "selected",
  )
    ? "failed"
    : null;
}
