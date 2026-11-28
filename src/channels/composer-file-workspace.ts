import type { DraftLocation } from "../mattermost/native-rest.ts";
import type { SubmitDraftFiles } from "./draft-editor.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";

type Open = WorkspaceConnection["openDraftFileWorkspace"];
type Native = Awaited<ReturnType<Open>>;
type Snapshot = Awaited<ReturnType<Native["read"]>>;
type Selection = Awaited<ReturnType<Native["choose"]>>[number];
type Refused = Exclude<Selection, { kind: "added" }>;
export type DraftFile = Snapshot["files"][number];
type Allowed = Extract<Parameters<Native["choose"]>[1], { kind: "allowed" }>;
export type DraftNotice =
  | { kind: "refused"; files: Refused[]; limit: string }
  | { kind: "unavailable" };
export type DraftFileAnnouncement =
  | { kind: "failed" | "ready" | "removed" | "cancelled"; files: DraftFile[] }
  | { kind: "refused" | "unavailable" | "syncFailed" };
type Observer = {
  visible: () => boolean;
  notify: (notice: DraftFileAnnouncement) => void;
};
type View = {
  files: DraftFile[];
  denied: boolean;
  busy: boolean;
  syncFailed: boolean;
  notice: DraftNotice | null;
};

export function isFileTransferring({ upload }: DraftFile) {
  return upload.kind === "reading" || upload.kind === "processing";
}

const pollMs = 150;

/** The screen owns one native workspace. Each editor observes just its own draft. */
export function createComposerFileWorkspace(
  open: Open,
  backgroundFailure: (
    place: DraftLocation,
    name: string,
    files: DraftFile[],
  ) => void,
) {
  let native: Promise<Native> | undefined;
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const drafts = new Map<string, ReturnType<typeof createDraft>>();
  const transferring = new Set<ReturnType<typeof createDraft>>();
  const denied = new Set<string>();

  function resource() {
    if (closed) return Promise.reject<Native>("cancelled");
    native ??= open().catch((error: unknown) => {
      native = undefined;
      throw error;
    });
    return native;
  }

  function schedule() {
    if (closed || timer !== undefined || !transferring.size) return;
    timer = setTimeout(() => {
      void Promise.all([...transferring].map((draft) => draft.poll())).finally(
        () => {
          timer = undefined;
          schedule();
        },
      );
    }, pollMs);
  }

  function forbid({ channelId }: DraftLocation) {
    if (denied.has(channelId)) return;
    denied.add(channelId);
    for (const draft of drafts.values())
      if (draft.place.channelId === channelId) draft.forbid();
  }

  function createDraft(place: DraftLocation) {
    let name = "";
    let view: View = {
      files: [],
      busy: false,
      syncFailed: false,
      denied: denied.has(place.channelId),
      notice: null,
    };
    const listeners = new Set<() => void>();
    const announcements = new Set<Observer>();
    const ready: DraftFile[] = [];
    let revision = 0;

    function publish(change: Partial<View>) {
      if (closed) return;
      view = { ...view, ...change };
      for (const listener of listeners) listener();
    }

    function announce(notice: DraftFileAnnouncement) {
      if (closed) return;
      const visible = [...announcements].filter((listener) =>
        listener.visible(),
      );
      for (const listener of visible) listener.notify(notice);
      if (!visible.length && notice.kind === "failed")
        backgroundFailure(place, name, notice.files);
    }

    function apply(snapshot: Snapshot) {
      const previous = new Map(
        view.files.map((file) => [file.id, file.upload.kind]),
      );
      const receiver: DraftFile[] = [];
      const failed: DraftFile[] = [];
      for (const file of snapshot.files) {
        const last = previous.get(file.id);
        if (last === file.upload.kind) continue;
        if (file.upload.kind === "failed" || file.upload.kind === "selected")
          failed.push(file);
        if (file.upload.kind === "ready") receiver.push(file);
      }
      if (snapshot.channelDenial) forbid(place);
      publish({ files: snapshot.files, syncFailed: false });
      if (failed.length) announce({ kind: "failed", files: failed });
      if ([...announcements].some((listener) => listener.visible()))
        ready.push(...receiver);
      if (snapshot.files.some(isFileTransferring)) transferring.add(draft);
      else {
        transferring.delete(draft);
        const finished = ready.splice(0);
        if (finished.length && !failed.length)
          announce({ kind: "ready", files: finished });
      }
      schedule();
    }

    async function read() {
      const ticket = ++revision;
      try {
        const snapshot = await (await resource()).read(place);
        if (closed || ticket !== revision) return false;
        apply(snapshot);
        return true;
      } catch {
        if (!closed && ticket === revision) {
          transferring.delete(draft);
          publish({ syncFailed: true });
          announce({ kind: "syncFailed" });
        }
        return false;
      }
    }

    function unavailable() {
      publish({ notice: { kind: "unavailable" } });
      announce({ kind: "unavailable" });
    }

    async function change(run: (workspace: Native) => Promise<void>) {
      if (closed || view.busy) return false;
      revision++;
      publish({ busy: true, notice: null });
      let workspace: Native | undefined;
      try {
        workspace = await resource();
        if (closed) return false;
        await run(workspace);
        if (closed) return false;
        return await read();
      } catch (error) {
        if (!closed && error !== "cancelled") {
          if (error === "permission_denied") forbid(place);
          else unavailable();
          if (workspace) await read();
        }
        return false;
      } finally {
        publish({ busy: false });
      }
    }

    const draft = {
      place,
      snapshot: () => view,
      subscribe(listener: () => void) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      observe(label: string, listener: Observer) {
        name = label;
        announcements.add(listener);
        void draft.resync();
        return () => {
          announcements.delete(listener);
        };
      },
      forbid: () => publish({ denied: true }),
      async poll() {
        if (!closed && !view.busy) await read();
      },
      async resync() {
        if (closed || view.busy || !view.syncFailed) return;
        publish({ busy: true });
        try {
          await read();
        } finally {
          publish({ busy: false });
        }
      },
      choose(policy: Allowed) {
        return change(async (workspace) => {
          const choices = await workspace.choose(place, policy);
          if (closed) return;
          const refused: Refused[] = [];
          const added: DraftFile[] = [];
          for (const choice of choices) {
            if (choice.kind === "added") added.push(choice.file);
            else refused.push(choice);
          }
          if (refused.length) {
            publish({
              notice: {
                kind: "refused",
                files: refused,
                limit: policy.maxFileBytes,
              },
            });
            announce({ kind: "refused" });
          }
          if (!added.length) return;
          const starts = await Promise.allSettled(
            added.map(({ id }) => workspace.startUpload(place, id, policy)),
          );
          if (closed) return;
          const known = starts.flatMap((start) =>
            start.status === "fulfilled" ? [start.value] : [],
          );
          apply({
            files: view.files.concat(known),
            channelDenial: null,
          });
        });
      },
      retry(file: DraftFile, policy: Allowed) {
        return change(async (workspace) => {
          const current = await workspace.startUpload(place, file.id, policy);
          if (closed) return;
          apply({
            files: view.files.map((entry) =>
              entry.id === current.id ? current : entry,
            ),
            channelDenial: null,
          });
        });
      },
      async remove(file: DraftFile) {
        const removed = await change((workspace) =>
          workspace.remove(place, file.id),
        );
        if (removed)
          announce({
            kind: isFileTransferring(file) ? "cancelled" : "removed",
            files: [file],
          });
        return removed;
      },
      prepareSubmission(): SubmitDraftFiles | undefined {
        if (
          !view.files.length ||
          view.busy ||
          view.syncFailed ||
          view.files.some((file) => file.upload.kind !== "ready")
        )
          return undefined;
        const ids = view.files.map((file) => file.id);
        return async (textRevision) => {
          const result = await (await resource()).submit(
            place,
            textRevision,
            ids,
          );
          if (result.kind === "sending") {
            revision++;
            publish({ files: [], notice: null });
          }
          return result;
        };
      },
    };
    return draft;
  }

  return {
    draft(place: DraftLocation) {
      const key = JSON.stringify([place.channelId, place.rootId ?? null]);
      const existing = drafts.get(key);
      if (existing) return existing;
      const draft = createDraft(place);
      drafts.set(key, draft);
      return draft;
    },
    close() {
      closed = true;
      clearTimeout(timer);
      void native?.then((workspace) => workspace.close()).catch(() => {});
    },
  };
}

export type ComposerFiles = ReturnType<typeof createComposerFileWorkspace>;
export type ComposerDraftFiles = ReturnType<ComposerFiles["draft"]>;
