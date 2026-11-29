import { invoke } from "@tauri-apps/api/core";
import type { StagePost } from "./account-delivery.ts";
import type { DraftLocation } from "./native-rest.ts";

type UploadPolicy =
  | { kind: "allowed"; maxFileBytes: string }
  | { kind: "denied" | "unknown" };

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
  | { kind: "ready"; id: string; name: string; size: string };
type DraftFile = { id: string; document: Document; upload: Transfer };
type Selection =
  | { kind: "added"; file: DraftFile }
  | { kind: "unavailable" }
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
  files: { name: string; size: string | null }[];
};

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
) {
  const workspace = await whileOpen(() =>
    invoke<number>("open_draft_file_workspace", { rid }),
  );
  function request<T>(command: string, args?: Record<string, unknown>) {
    return whileOpen(() => invoke<T>(command, { ...args, rid, workspace }));
  }
  const files = {
    choose(draft: FileAddress, policy: UploadPolicy) {
      return request<Selection[]>("choose_draft_files", {
        draft,
        policy: uploadPolicy(policy),
      });
    },
    read<Result extends Snapshot = Snapshot>(draft: FileAddress) {
      return request<Result>("read_draft_files", { draft });
    },
    startUpload(draft: FileAddress, file: string, policy: UploadPolicy) {
      return request<DraftFile>("start_draft_file_upload", {
        draft,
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
    readDraftCollection(teamId: string) {
      return whileOpen(() => readDraftCollection(rid, teamId, workspace));
    },
    choose: (draft: DraftLocation, policy: UploadPolicy) =>
      files.choose(address(draft), policy),
    read: (draft: DraftLocation) => files.read(address(draft)),
    startUpload: (draft: DraftLocation, file: string, policy: UploadPolicy) =>
      files.startUpload(address(draft), file, policy),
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
      return {
        choose: (policy: UploadPolicy) => files.choose(draft, policy),
        read: () => files.read<EditSnapshot>(draft),
        startUpload: (file: string, policy: UploadPolicy) =>
          files.startUpload(draft, file, policy),
        remove: (file: string) => files.remove(draft, file),
        confirmUploadPolicy: (observedDenial: string, policy: UploadPolicy) =>
          files.confirmUploadPolicy(draft, observedDenial, policy),
        close: () => request<void>("close_post_edit_files", { draft }),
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
      return request<void>("close_draft_file_workspace");
    },
  };
}
