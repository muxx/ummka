import { invoke } from "@tauri-apps/api/core";
import type { StagePost } from "./account-delivery.ts";
import type { accountScheduleAttempts } from "./account-schedule-attempts.ts";
import type { SyncedServerDraft } from "./account-synced-drafts.ts";
import type { ComposerDraft, DraftLocation } from "./native-rest.ts";
import type { ReceivedFile } from "./received-file.ts";
import type { StoredSyncedDrafts } from "./stored-synced-drafts.ts";
import type { TeamSidebar } from "./team-sidebar.ts";

type UploadPolicy =
  | { kind: "allowed"; maxFileBytes: string }
  | { kind: "denied" | "unknown" };

export type PasteReceiver = { revision: string | null };

export type ComposerFileSource =
  | string
  | {
      images: File[];
      signal?: AbortSignal;
      receiver?: PasteReceiver;
    }
  | { media: { kind: "camera" | "gallery" } };

type Document = { name: string; size: string | null; mimeType: string | null };
type Failure = {
  kind:
    | "permissionDenied"
    | "policyUnavailable"
    | "tooLarge"
    | "sourceUnavailable"
    | "empty"
    | "transport"
    | "server"
    | "invalidFile"
    | "invalidReceipt";
  canRetry: boolean;
  status: number | null;
};
type Transfer =
  | { kind: "selected" }
  | { kind: "reading"; bytesRead: string; length: string | null }
  | { kind: "processing"; bytesRead: string }
  | { kind: "failed"; failure: Failure }
  | ({ kind: "ready"; id: string; name: string; size: string } & Pick<
      ReceivedFile,
      "mimeType" | "width" | "height" | "hasPreviewImage" | "archived"
    >);
type DraftFile = {
  workspace?: number;
  id: string;
  document: Document;
  upload: Transfer;
};
type Selection =
  | { kind: "added"; file: DraftFile }
  | { kind: "unavailable" | "full" }
  | { kind: "empty" | "tooLarge" | "limitReached"; document: Document };
type Snapshot = {
  files: DraftFile[];
  channelDenial: { revision: string; status: number } | null;
};
type EditSnapshot = Snapshot & { retainedFileIds: string[] };
type PostEditLocation = { channelId: string; postId: string };

type DraftCollectionEntry = {
  channelId: string;
  rootId: string | null;
  message: string;
  editedAt: number | null;
  files: { name: string | null; size: string | null }[];
};

type WorkingServerState =
  | Exclude<StoredSyncedDrafts, { kind: "available" }>
  | { kind: "available" };
type DraftOrigin = "empty" | "local" | "server";
type DraftPreview = {
  message: string;
  fileCount: number;
  editedAt: number | null;
  serverVersion?: string;
};

export type WorkingPersonalChannel = TeamSidebar["data"]["channels"][number] & {
  catalogTeamId: string;
};

type WorkingDraftRead = {
  kind: "address";
  server: WorkingServerState;
  personalChannel?: WorkingPersonalChannel;
  draft: {
    origin: DraftOrigin;
    local: ComposerDraft;
    serverDraft: SyncedServerDraft | null;
    serverVersion: string | null;
    serverAdoption:
      | { kind: "ready"; fileCount: number }
      | { kind: "fileLimit"; fileCount: number; limit: number }
      | { kind: "unsupported" | "commandPending" }
      | null;
    serverComparison: "same" | "missing" | null;
  } | null;
  files: DraftFile[];
};
type WorkingDraftList = {
  kind: "list";
  server: WorkingServerState;
  drafts: (DraftPreview & {
    channelId: string;
    rootId: string | null;
    origin: DraftOrigin;
    serverAlternative: DraftPreview | null;
  })[];
};

type DraftWrite =
  | { kind: "adopted" | "cleared"; draft: ComposerDraft }
  | { kind: "conflict" | "unsupported" };
type RetainedDraftFileRemoval =
  | { kind: "updated"; draft: ComposerDraft; files: DraftFile[] }
  | { kind: "conflict" };
type DraftChange =
  | { kind: "adoptServer"; serverVersion: string }
  | { kind: "discardLocal" }
  | { kind: "removeRetainedFile"; fileId: string };

export function readDraftCollection(
  rid: number,
  teamId: string,
  workspace?: number,
) {
  return invoke<DraftCollectionEntry[]>("read_draft_collection", {
    rid,
    teamId,
    workspace,
  });
}

export function readWorkingDrafts(
  rid: number,
  teamId: string,
  workspace?: number,
) {
  return invoke<WorkingDraftList>("read_working_drafts", {
    rid,
    teamId,
    workspace,
  });
}

export function readWorkingDraft(
  rid: number,
  teamId: string,
  draft: DraftLocation,
  workspace?: number,
) {
  return invoke<WorkingDraftRead>("read_working_drafts", {
    rid,
    teamId,
    address: address(draft),
    workspace,
  });
}

export function clearWorkingServerDraft(
  rid: number,
  teamId: string,
  draft: DraftLocation,
  expectedLocalRevision: string | null,
  serverVersion: string,
) {
  return invoke<boolean>("clear_working_server_draft", {
    rid,
    teamId,
    address: address(draft),
    expectedLocalRevision,
    serverVersion,
  });
}

function address({ channelId, rootId }: DraftLocation) {
  return { channelId, rootId: rootId ?? null };
}

type FileAddress =
  | ReturnType<typeof address>
  | { channelId: string; edit: { postId: string; owner: string } };

function uploadPolicy(policy: UploadPolicy): UploadPolicy {
  return policy.kind === "allowed"
    ? { kind: "allowed", maxFileBytes: policy.maxFileBytes }
    : { kind: policy.kind };
}

export async function openDraftFileWorkspace(
  rid: number,
  whileOpen: <T>(operation: () => Promise<T>) => Promise<T>,
  draftChanged: () => void,
  scheduleForWorkspace: ReturnType<typeof accountScheduleAttempts>["attach"],
) {
  const workspace = await whileOpen(() =>
    invoke<number>("open_draft_file_workspace", { rid }),
  );
  const lifetime = new AbortController();
  function request<T>(command: string, args?: Record<string, unknown>) {
    return whileOpen(() => invoke<T>(command, { ...args, rid, workspace }));
  }
  function bindFiles<T extends { files: DraftFile[] }>(snapshot: T) {
    return {
      ...snapshot,
      files: snapshot.files.map((file) => ({ ...file, workspace })),
    };
  }
  async function changeWorkingDraft<
    Result extends DraftWrite | RetainedDraftFileRemoval,
  >(
    teamId: string,
    draft: DraftLocation,
    expectedLocalRevision: string | null,
    selected: readonly string[],
    change: DraftChange,
  ) {
    const result = await request<Result>("change_working_draft", {
      request: {
        teamId,
        address: address(draft),
        expectedLocalRevision,
        selected,
        change,
      },
    });
    if (
      result.kind === "adopted" ||
      result.kind === "cleared" ||
      result.kind === "updated"
    )
      draftChanged();
    return result;
  }
  const files = {
    async choose(
      draft: FileAddress,
      policy: UploadPolicy,
      source?: ComposerFileSource,
      signal = lifetime.signal,
    ) {
      if (typeof source === "object" && "images" in source) {
        if (policy.kind !== "allowed") throw "permission_denied";
        const snapshot = await request<
          Pick<Snapshot, "channelDenial"> & { availableSlots: number }
        >("read_draft_files", { draft });
        if (snapshot.channelDenial) throw "permission_denied";
        let slots = snapshot.availableSlots;
        const selected: Selection[] = [];
        async function discard(
          error: "permission_denied" | "cancelled",
        ): Promise<never> {
          await Promise.all(
            selected.flatMap((item) =>
              item.kind === "added" ? [files.remove(draft, item.file.id)] : [],
            ),
          );
          throw error;
        }
        for (const file of source.images) {
          if (source.signal?.aborted) return discard("cancelled");
          signal.throwIfAborted();
          const name = file.name || "image." + file.type.slice(6).split("+")[0];
          const document = {
            name,
            mimeType: file.type,
            size: String(file.size),
          };
          if (BigInt(file.size) > BigInt(policy.maxFileBytes)) {
            selected.push({ kind: "tooLarge", document });
            continue;
          }
          if (!file.size) {
            selected.push({ kind: "empty", document });
            continue;
          }
          if (slots <= 0) {
            selected.push({ kind: "limitReached", document });
            continue;
          }
          try {
            const metadata = {
              rid,
              workspace,
              draft,
              receiver: source.receiver,
              policy: uploadPolicy(policy),
              name,
              mimeType: file.type,
            };
            const body = await whileOpen(() => file.arrayBuffer());
            signal.throwIfAborted();
            if (source.signal?.aborted) return discard("cancelled");
            const result = await whileOpen(() =>
              invoke<Selection[]>("paste_draft_image", body, {
                headers: {
                  "x-ummka-image": encodeURIComponent(JSON.stringify(metadata)),
                },
              }),
            );
            selected.push(...result);
            if (result.some((item) => item.kind === "limitReached")) slots = 0;
            else slots -= result.filter((item) => item.kind === "added").length;
          } catch (error) {
            signal.throwIfAborted();
            if (
              error === "unknown_edit_owner" ||
              error === "unknown_workspace" ||
              error === "unknown_connection" ||
              error === "account_unavailable" ||
              error === "session_unavailable"
            )
              throw "cancelled";
            if (error === "permission_denied" || error === "cancelled")
              return discard(error);
            selected.push({ kind: "unavailable" });
          }
        }
        signal.throwIfAborted();
        if (source.signal?.aborted) return discard("cancelled");
        return selected;
      }
      return request<Selection[]>("choose_draft_files", {
        draft,
        ...(typeof source === "string" ? { dropToken: source } : source),
        policy: uploadPolicy(policy),
      });
    },
    async read<Result extends Snapshot = Snapshot>(
      draft: FileAddress,
      receiver?: PasteReceiver,
    ): Promise<Result> {
      const snapshot = await request<Result>("read_draft_files", {
        draft,
        ...(receiver && { receiver }),
      });
      return bindFiles(snapshot);
    },
    startUpload(
      draft: FileAddress,
      file: string,
      policy: UploadPolicy,
      receiver?: PasteReceiver,
    ) {
      return request<DraftFile>("start_draft_file_upload", {
        draft,
        ...(receiver && { receiver }),
        file,
        policy: uploadPolicy(policy),
      });
    },
    remove(draft: FileAddress, file: string) {
      return request<void>("remove_draft_file", {
        draft,
        file,
      });
    },
    confirmUploadPolicy(
      draft: FileAddress,
      observedDenial: string,
      policy: UploadPolicy,
    ) {
      return request<boolean>("confirm_draft_file_upload_policy", {
        draft,
        observedDenial,
        policy: uploadPolicy(policy),
      });
    },
  };
  return {
    ...scheduleForWorkspace(workspace),
    readDraftCollection(teamId: string) {
      return whileOpen(() => readDraftCollection(rid, teamId, workspace));
    },
    readWorkingDrafts(teamId: string) {
      return whileOpen(() => readWorkingDrafts(rid, teamId, workspace));
    },
    readWorkingDraft(teamId: string, draft: DraftLocation) {
      return whileOpen(() => readWorkingDraft(rid, teamId, draft, workspace));
    },
    adoptWorkingServerDraft(
      teamId: string,
      draft: DraftLocation,
      expectedLocalRevision: string | null,
      serverVersion: string,
      selected: readonly string[],
    ) {
      return changeWorkingDraft<DraftWrite>(
        teamId,
        draft,
        expectedLocalRevision,
        selected,
        {
          kind: "adoptServer",
          serverVersion,
        },
      );
    },
    clearWorkingDraft(
      teamId: string,
      draft: DraftLocation,
      expectedLocalRevision: string | null,
      selected: readonly string[],
    ) {
      return changeWorkingDraft<DraftWrite>(
        teamId,
        draft,
        expectedLocalRevision,
        selected,
        {
          kind: "discardLocal",
        },
      );
    },
    async removeRetainedWorkingDraftFile(
      teamId: string,
      draft: DraftLocation,
      expectedLocalRevision: string | null,
      selected: readonly string[],
      fileId: string,
    ) {
      const result = await changeWorkingDraft<RetainedDraftFileRemoval>(
        teamId,
        draft,
        expectedLocalRevision,
        selected,
        { kind: "removeRetainedFile", fileId },
      );
      return result.kind === "updated" ? bindFiles(result) : result;
    },
    choose: (
      draft: DraftLocation,
      policy: UploadPolicy,
      token?: ComposerFileSource,
    ) => files.choose(address(draft), policy, token),
    read: (draft: DraftLocation, receiver?: PasteReceiver) =>
      files.read(address(draft), receiver),
    startUpload: (
      draft: DraftLocation,
      file: string,
      policy: UploadPolicy,
      receiver?: PasteReceiver,
    ) => files.startUpload(address(draft), file, policy, receiver),
    remove: (draft: DraftLocation, file: string) =>
      files.remove(address(draft), file),
    confirmUploadPolicy: (
      draft: DraftLocation,
      observedDenial: string,
      policy: UploadPolicy,
    ) => files.confirmUploadPolicy(address(draft), observedDenial, policy),
    async openEdit(
      { channelId, postId }: PostEditLocation,
      retainedFileIds: readonly string[],
    ) {
      const owner = await request<string>("open_post_edit_files", {
        channelId,
        postId,
        retainedFileIds,
      });
      const draft = { channelId, edit: { postId, owner } };
      const editLifetime = new AbortController();
      const signal = AbortSignal.any([lifetime.signal, editLifetime.signal]);
      return {
        choose: (policy: UploadPolicy, token?: ComposerFileSource) =>
          files.choose(draft, policy, token, signal),
        read: () => files.read<EditSnapshot>(draft),
        startUpload: (
          file: string,
          policy: UploadPolicy,
          receiver?: PasteReceiver,
        ) => files.startUpload(draft, file, policy, receiver),
        remove: (file: string) => files.remove(draft, file),
        confirmUploadPolicy: (observedDenial: string, policy: UploadPolicy) =>
          files.confirmUploadPolicy(draft, observedDenial, policy),
        close: () => {
          editLifetime.abort("cancelled");
          return request<void>("close_post_edit_files", { draft });
        },
      };
    },
    stage(
      draft: DraftLocation,
      expectedRevision: string | null,
      selected: readonly string[],
    ) {
      return request<StagePost>("stage_draft_post_with_files", {
        draft: address(draft),
        expectedRevision,
        selected,
      });
    },
    close() {
      lifetime.abort("cancelled");
      return request<void>("close_draft_file_workspace");
    },
  };
}
