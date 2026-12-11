import type {
  ComposerDraft,
  DraftLocation,
  openAccountRestConnection,
} from "../mattermost/native-rest.ts";

import { parseComposerSubmission } from "./composer-submission.ts";

type DraftStorage = Pick<
  Awaited<ReturnType<typeof openAccountRestConnection>>,
  "readDraft" | "saveDraft" | "submitDraft"
>;
export type SubmitDraftFiles = (
  revision: string | null,
  isCurrent: () => boolean,
) => Promise<
  Awaited<ReturnType<DraftStorage["submitDraft"]>> | { kind: "unchanged" }
>;

type RemoveRetainedFile = (
  revision: string | null,
) => Promise<{ kind: "updated"; draft: ComposerDraft } | { kind: "conflict" }>;

type EditorState = {
  message: string;
  recalled?: string;
  stored: ComposerDraft;
  conflict: boolean;
  submitting: boolean;
  changingFiles: boolean;
  error: unknown;
};

/** One editor owns one channel or thread on a particular account connection. */
export async function openDraftEditor(
  storage: DraftStorage,
  location: DraftLocation,
) {
  const key = Object.freeze({ ...location });
  const stored = await storage.readDraft(key);
  let state: EditorState = {
    message: stored.message,
    stored,
    conflict: false,
    submitting: false,
    changingFiles: false,
    error: null,
  };
  let editGeneration = 0;
  let pendingInput = new AbortController();
  function replaceDraft() {
    pendingInput.abort();
    pendingInput = new AbortController();
  }
  const listeners = new Set<() => void>();
  // An IPC failure can hide a committed SQLite write. Only a subsequent device result settles it.
  let writeUnconfirmed = false;
  let lastFailure: "read" | "write" | { keep: string | null } = "read";
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active:
    | {
        kind: "read" | "write" | "submit" | "files";
        done: Promise<unknown>;
        savedDraft?: ComposerDraft;
      }
    | undefined;

  function publish(next: EditorState) {
    if (next.message !== state.message || (next.conflict && !state.conflict))
      editGeneration++;
    if (next.recalled !== next.message || next.conflict) delete next.recalled;
    state = next;
    for (const listener of listeners) listener();
  }

  function unschedule() {
    clearTimeout(timer);
    timer = undefined;
  }

  function start<T>(
    kind: "read" | "write" | "submit" | "files",
    operation: () => Promise<T>,
  ) {
    const done = operation().finally(() => {
      active = undefined;
    });
    active = { kind, done };
    return done;
  }

  async function saveCurrent() {
    const { message, stored } = state;
    try {
      const result = await storage.saveDraft({
        ...key,
        expectedRevision: stored.revision,
        message,
      });
      writeUnconfirmed = false;
      if (result.kind === "saved" && active?.kind === "write")
        active.savedDraft = result.draft;
      if (result.kind === "conflict") replaceDraft();
      const conflict =
        result.kind === "conflict" && state.message !== result.draft.message;
      if (conflict) unschedule();
      // Typing may have continued while the device was writing this revision.
      publish({ ...state, stored: result.draft, conflict, error: null });
      return result;
    } catch (error) {
      writeUnconfirmed = true;
      lastFailure = "write";
      publish({ ...state, error });
      throw error;
    }
  }

  function flush(): Promise<void> {
    unschedule();
    // A different device operation cannot cancel a queued compare-and-save.
    if (active && active.kind !== "write")
      return active.done.then(flush, flush);
    if (active) return active.done.then(flush);
    if (
      state.conflict ||
      (state.message === state.stored.message && !writeUnconfirmed)
    )
      return Promise.resolve();
    return start("write", saveCurrent).then(() => {});
  }

  function scheduleSave() {
    timer = setTimeout(() => {
      void flush().catch(() => {});
    }, 600);
  }

  function edit(message: string, recalled = false) {
    if (message === state.message) return;
    unschedule();
    const matches = message === state.stored.message;
    const conflict = state.conflict && !matches;
    publish({
      ...state,
      message,
      recalled:
        recalled &&
        parseComposerSubmission({
          message,
          hasAttachments: false,
          scheduled: false,
        }).kind !== "post"
          ? message
          : undefined,
      conflict,
      error: matches && !writeUnconfirmed ? null : state.error,
    });
    if (
      !conflict &&
      (!matches || writeUnconfirmed || (active && active.kind !== "read"))
    ) {
      scheduleSave();
    }
  }

  async function readCurrent() {
    let latest: ComposerDraft;
    try {
      latest = await storage.readDraft(key);
    } catch (error) {
      lastFailure = "read";
      publish({ ...state, error });
      throw error;
    }
    const sameText = state.message === state.stored.message;
    const clean = sameText && !writeUnconfirmed;
    writeUnconfirmed = false;
    if (latest.revision === state.stored.revision) {
      if (
        (state.conflict && sameText) ||
        (state.error !== null && (sameText || lastFailure === "read"))
      ) {
        publish({
          ...state,
          conflict: state.conflict && !sameText,
          error: null,
        });
        if (!sameText && !state.conflict && timer === undefined) scheduleSave();
      }
      return;
    }
    // A refresh can skip the cleared revision if another window has already typed again.
    replaceDraft();
    unschedule();
    const conflict = !clean && latest.message !== state.message;
    publish({
      ...state,
      message: conflict ? state.message : latest.message,
      stored: latest,
      conflict,
      error: null,
    });
  }

  function refresh(): Promise<void> {
    if (active?.kind === "read") return active.done.then(() => {});
    if (active) return active.done.then(refresh);
    return start("read", readCurrent);
  }

  async function removeRetainedFile(
    expectedRevision: string | null,
    remove: RemoveRetainedFile,
  ) {
    let revision = expectedRevision;
    const matches = () =>
      !state.conflict &&
      !state.stored.commandPending &&
      state.stored.revision === revision;
    if (state.changingFiles || state.submitting || !matches()) return false;
    unschedule();
    publish({ ...state, changingFiles: true });
    try {
      while (active) {
        const pending = active;
        await pending.done;
        // Moving focus to the tile can start a save before the click.
        if (pending.savedDraft === state.stored)
          revision = state.stored.revision;
      }
      if (!matches()) return false;
      return await start("files", async () => {
        if (state.message !== state.stored.message || writeUnconfirmed) {
          const saved = await saveCurrent();
          if (saved.kind === "conflict" || state.conflict) return false;
        }
        const result = await remove(state.stored.revision);
        if (result.kind === "conflict") {
          await readCurrent();
          return false;
        }
        // The file change does not own keystrokes typed while it was settling.
        publish({ ...state, stored: result.draft, error: null });
        return true;
      });
    } catch (error) {
      if (state.error !== error && error !== "cancelled") {
        lastFailure = "read";
        publish({ ...state, error });
      }
      return false;
    } finally {
      publish({ ...state, changingFiles: false });
      if (
        !state.conflict &&
        state.message !== state.stored.message &&
        timer === undefined
      )
        scheduleSave();
    }
  }

  async function takeStored(seenRevision: string | null): Promise<void> {
    if (active) {
      await active.done;
      return takeStored(seenRevision);
    }
    if (!state.conflict || state.stored.revision !== seenRevision) return;
    unschedule();
    publish({
      ...state,
      message: state.stored.message,
      // An unacknowledged write may have changed the revision shown by this choice.
      conflict: writeUnconfirmed,
      error: null,
    });
    if (writeUnconfirmed) return refresh();
  }

  // The native staging transaction checks the revision again if another window has written.
  async function prepareSubmission(
    signal?: AbortSignal,
    submitFiles?: SubmitDraftFiles,
  ) {
    const { message, stored } = state;
    const generation = editGeneration;
    const hasAttachments = Boolean(submitFiles || stored.adopted?.files.length);
    if (
      signal?.aborted ||
      state.submitting ||
      state.changingFiles ||
      state.conflict ||
      (!message.trim() && !hasAttachments)
    )
      return null;
    await flush();
    const revision = state.stored.revision;
    const isCurrent = () =>
      !signal?.aborted &&
      !state.conflict &&
      !state.changingFiles &&
      editGeneration === generation &&
      state.message === message &&
      state.stored.message === message &&
      state.stored.revision === revision;
    if (
      (revision === null && !submitFiles) ||
      (message === stored.message && revision !== stored.revision) ||
      state.submitting ||
      state.changingFiles ||
      !isCurrent()
    )
      return null;
    return {
      message,
      revision,
      hasAttachments,
      isCurrent,
      location: key,
      submitPost: () => submit({ isCurrent, submitFiles }),
    };
  }

  async function submit(prepared?: {
    isCurrent: () => boolean;
    submitFiles?: SubmitDraftFiles;
  }) {
    const submitFiles = prepared?.submitFiles;
    const intended = state.message;
    const unchanged = { kind: "unchanged" } as const;
    if (
      state.submitting ||
      state.changingFiles ||
      state.conflict ||
      (!intended.trim() &&
        !submitFiles &&
        !state.stored.adopted?.files.length) ||
      prepared?.isCurrent() === false
    )
      return unchanged;
    unschedule();
    publish({ ...state, submitting: true });
    try {
      // Use the same queue as autosave and focus refresh until SQLite finishes the handoff.
      // The separate HTTP completion never holds this queue.
      while (active) {
        const pending = active;
        if (pending.kind === "read") await pending.done.catch(() => {});
        else await pending.done;
      }
      if (
        state.conflict ||
        state.message !== intended ||
        prepared?.isCurrent() === false
      )
        return unchanged;
      return await start("submit", async () => {
        if (writeUnconfirmed || state.stored.message !== intended)
          await saveCurrent();
        const revision = state.stored.revision;
        if (
          state.conflict ||
          state.message !== intended ||
          state.stored.message !== intended ||
          prepared?.isCurrent() === false
        )
          return unchanged;
        const result = prepared?.submitFiles
          ? await prepared.submitFiles(revision, prepared.isCurrent)
          : revision === null
            ? unchanged
            : await storage.submitDraft({ ...key, revision });
        if (result.kind === "unchanged") return result;
        if (result.kind === "offline") return result;
        replaceDraft();
        const typed = state.message !== intended;
        const conflict =
          result.kind === "notStaged" &&
          typed &&
          state.message !== result.draft.message;
        if (conflict || !typed) unschedule();
        publish({
          ...state,
          message: typed ? state.message : result.draft.message,
          stored: result.draft,
          conflict,
          error: null,
        });
        return result;
      });
    } catch (error) {
      if (error === "files_changed" || error === "files_not_ready") throw error;
      // A device retry may save or reread the text. Only a new submit action can send it.
      lastFailure = state.message === state.stored.message ? "read" : "write";
      publish({ ...state, error });
      throw error;
    } finally {
      publish({ ...state, submitting: false });
    }
  }

  function keepLocal(seenRevision: string | null): Promise<void> {
    if (active) return active.done.then(() => keepLocal(seenRevision));
    if (!state.conflict || state.stored.revision !== seenRevision)
      return Promise.resolve();
    unschedule();
    // Keep the conflict and its actions visible until the device confirms the accepted revision.
    return start("write", saveCurrent).then(
      () => {
        if (
          !state.conflict &&
          state.message !== state.stored.message &&
          timer === undefined
        )
          scheduleSave();
      },
      (error: unknown) => {
        if (state.message !== state.stored.message) {
          unschedule();
          lastFailure = { keep: seenRevision };
          if (!state.conflict) publish({ ...state, conflict: true });
        }
        throw error;
      },
    );
  }

  return {
    location: key,
    pendingInput: () => pendingInput.signal,
    async attachImages(
      choose: (revision: string | null) => Promise<boolean> | undefined,
    ) {
      const receiver = pendingInput.signal;
      while (active) {
        try {
          await active.done;
        } catch {
          return;
        }
      }
      if (receiver.aborted || state.conflict || state.submitting) return;
      // Keystrokes remain editable. Autosave waits until native staging checks this revision.
      await start("files", async () => choose(state.stored.revision));
    },
    getSnapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    edit,
    submit: () => submit(),
    prepareSubmission,
    removeRetainedFile,
    flush,
    refresh,
    takeStored,
    keepLocal,
    retryStorage() {
      if (state.error === null) return Promise.resolve();
      if (lastFailure === "read") return refresh();
      if (typeof lastFailure === "object" && state.conflict)
        return keepLocal(lastFailure.keep);
      return flush();
    },
  };
}
