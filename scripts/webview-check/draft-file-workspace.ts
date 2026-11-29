import { invoke } from "@tauri-apps/api/core";
import {
  type DraftLocation,
  openAccountRestConnection,
} from "../../src/mattermost/native-rest.ts";
import { fixtureDeadline } from "./fixture-step.ts";

type Account = Awaited<ReturnType<typeof openAccountRestConnection>>;
type Workspace = Awaited<ReturnType<Account["openDraftFileWorkspace"]>>;
type Edit = Awaited<ReturnType<Workspace["openEdit"]>>;
type Upload = Awaited<ReturnType<Workspace["startUpload"]>>["upload"];
type Control = (step: string, name: string) => Promise<void>;
const channel = { channelId: "draftfileworkspace".padEnd(26, "0") };
const otherChannel = { channelId: "draftfileworkspaceother".padEnd(26, "0") };
const thread = { ...channel, rootId: "draftworkspaceownroot".padEnd(26, "0") };
const allowed = { kind: "allowed", maxFileBytes: "9007199254740993" } as const;

function check(value: unknown, message: string): asserts value {
  if (!value) throw Error(message);
}

function failure(pending: Promise<unknown>) {
  return pending.then(
    () => undefined,
    (error: unknown) => error,
  );
}

async function rejects(pending: Promise<unknown>, expected: string) {
  const error = await failure(pending);
  check(error === expected, `expected ${expected}, received ${String(error)}`);
}

function prepare(
  choice:
    | "pair"
    | "fast"
    | "retry"
    | "denied"
    | "heldUpload"
    | "cancel"
    | "heldPicker"
    | "latePicker"
    | "observeLatePicker"
    | "releaseLatePicker",
) {
  return invoke<void>("prepare_draft_picker_fixture", { choice });
}

function waitForPicker(choice: "observeLatePicker" | "releaseLatePicker") {
  return fixtureDeadline(choice, async () => {
    for (;;) {
      const error = await failure(prepare(choice));
      if (error === undefined) return;
      check(
        error === "unavailable",
        `unexpected picker signal: ${String(error)}`,
      );
      await new Promise<void>((resolve) => setTimeout(resolve, 10));
    }
  });
}

function waitForUpload<K extends Upload["kind"]>(
  workspace: Workspace,
  draft: DraftLocation,
  id: string,
  kind: K,
): Promise<Extract<Upload, { kind: K }>> {
  return waitForFile(() => workspace.read(draft), id, kind);
}

function waitForFile<K extends Upload["kind"]>(
  read: Edit["read"] | (() => ReturnType<Workspace["read"]>),
  id: string,
  kind: K,
): Promise<Extract<Upload, { kind: K }>> {
  return fixtureDeadline(`draft upload ${kind}`, async () => {
    for (;;) {
      const state = (await read()).files.find((file) => file.id === id)?.upload;
      check(state, "the native draft file disappeared");
      if (state.kind === kind) return state as Extract<Upload, { kind: K }>;
      check(state.kind !== "failed", `upload failed waiting for ${kind}`);
      await new Promise<void>((resolve) => setTimeout(resolve, 10));
    }
  });
}

export async function checkPostEditFileOwnership(
  account: Account,
  userId: string,
  control: Control,
) {
  const workspace = await account.openDraftFileWorkspace();
  const parent = (await account.readPostAnchor(thread.rootId)).post;
  const left = (
    await account.readPostAnchor("draftworkspaceownleft".padEnd(26, "0"))
  ).post;
  const right = (
    await account.readPostAnchor("draftworkspaceownright".padEnd(26, "0"))
  ).post;
  check(
    parent?.rootId === null &&
      parent.channelId === thread.channelId &&
      parent.userId === userId &&
      left?.rootId === thread.rootId &&
      right?.rootId === thread.rootId &&
      left.channelId === thread.channelId &&
      right.channelId === thread.channelId &&
      left.userId === userId &&
      right.userId === userId,
    "two confirmed own replies to the same root",
  );
  const original = left.attachments?.fileIds;
  check(original?.length === 10 && original[0], "ten published files");
  const leftAddress = { ...channel, postId: left.id };
  const rightAddress = { ...channel, postId: right.id };
  const first = await workspace.openEdit(leftAddress, original);
  const second = await workspace.openEdit(
    rightAddress,
    right.attachments?.fileIds ?? [],
  );
  const timeline = await workspace.openEdit(
    { ...channel, postId: parent.id },
    [],
  );
  const queue = (await account.readPendingPosts({ ...thread, limit: 10 })).map(
    (row) => row.pendingId,
  );
  const saved = await account.saveDraft({
    ...thread,
    expectedRevision: (await account.readDraft(thread)).revision,
    message: "Independent unsent reply",
  });
  check(saved.kind === "saved", "ordinary text revision");

  await prepare("pair");
  const [ordinary] = await workspace.choose(thread, allowed);
  check(ordinary?.kind === "added", "native ordinary source");
  await prepare("fast");
  const [channelDraft] = await workspace.choose(channel, allowed);
  await prepare("fast");
  const [channelEdit] = await timeline.choose(allowed);
  check(
    channelDraft?.kind === "added" &&
      channelEdit?.kind === "added" &&
      channelDraft.file.id !== channelEdit.file.id,
    "channel composer and published root are separate owners",
  );
  await prepare("pair");
  const [sibling] = await second.choose(allowed);
  check(
    sibling?.kind === "added" && sibling.file.id !== ordinary.file.id,
    "native sibling source",
  );
  await rejects(first.remove(sibling.file.id), "unknown_file");
  await prepare("pair");
  check(
    (await first.choose(allowed)).every(
      (result) => result.kind === "limitReached",
    ),
    "published files use all ten slots",
  );
  await first.remove(original[0]);
  await prepare("pair");
  const [temporary, extra] = await first.choose(allowed);
  check(
    temporary?.kind === "added" && extra?.kind === "limitReached",
    "removing a published file opens one slot",
  );
  await first.remove(temporary.file.id);
  await prepare("fast");
  const [fast] = await first.choose(allowed);
  check(fast?.kind === "added", "removing a selected source opens one slot");
  await first.startUpload(fast.file.id, allowed);
  const receipt = await waitForFile(first.read, fast.file.id, "ready");
  const desired = [...(await first.read()).retainedFileIds, receipt.id];
  const concurrent = await workspace.openEdit(leftAddress, original);
  check(
    (await concurrent.read()).files.length === 0 &&
      (await concurrent.read()).retainedFileIds.join() === original.join(),
    "two openings of the same reply remain independent",
  );
  await concurrent.close();
  const confirmed = await account.editOwnPostMessage(left, {
    message: "Published reply with independently owned files",
    fileIds: desired,
  });
  const published = confirmed.attachments?.fileIds;
  check(
    published?.join() === desired.join() &&
      (
        await account.readSavedPost(channel.channelId, left.id)
      )?.attachments?.fileIds?.join() === desired.join(),
    "signed edit persisted retained and uploaded file IDs",
  );
  await first.close();
  await rejects(first.read(), "unknown_edit_owner");
  const reopened = await workspace.openEdit(leftAddress, published);
  check(
    (await reopened.read()).files.length === 0 &&
      (await reopened.read()).retainedFileIds.join() === desired.join(),
    "reopened editor uses only confirmed files",
  );

  await prepare("denied");
  const [denied] = await second.choose(allowed);
  check(denied?.kind === "added", "permission test selection");
  await second.startUpload(denied.file.id, allowed);
  const refusal = await waitForFile(second.read, denied.file.id, "failed");
  check(refusal.failure.status === 403, "confirmed upload denial");
  const marker = (await second.read()).channelDenial;
  check(
    marker?.status === 403 &&
      (await reopened.read()).channelDenial?.revision === marker.revision &&
      (await workspace.read(thread)).channelDenial?.revision ===
        marker.revision &&
      (await workspace.read(otherChannel)).channelDenial === null,
    "edit and draft share the denial only in their channel",
  );
  await rejects(reopened.choose(allowed), "permission_denied");
  await rejects(
    first.confirmUploadPolicy(marker.revision, allowed),
    "unknown_edit_owner",
  );
  await prepare("fast");
  const other = await workspace.openEdit(
    { ...otherChannel, postId: "t".repeat(26) },
    [],
  );
  check(
    (await other.choose(allowed))[0]?.kind === "added",
    "another channel can still choose",
  );
  check(
    await reopened.confirmUploadPolicy(marker.revision, allowed),
    "a fresh policy clears the same denial",
  );

  await prepare("pair");
  const [held] = await second.choose(allowed);
  check(held?.kind === "added", "late upload source");
  await second.startUpload(held.file.id, allowed);
  await control("received", "bridge-slow-2");
  await second.close();
  await control("closed", "bridge-slow-2");
  const picking = await workspace.openEdit(rightAddress, []);
  await control("release-draft-upload", "bridge-slow-2");
  check(
    (await picking.read()).files.length === 0,
    "late upload did not reach the new opening",
  );

  await prepare("latePicker");
  const pending = failure(picking.choose(allowed));
  await waitForPicker("observeLatePicker");
  await picking.close();
  check(
    (await pending) === "cancelled",
    "closing an editor cancels its active picker",
  );
  const fresh = await workspace.openEdit(rightAddress, []);
  await prepare("heldPicker");
  const freshPick = failure(fresh.choose(allowed));
  await waitForPicker("releaseLatePicker");
  check(
    (await fresh.read()).files.length === 0,
    "late native callback crossed openings",
  );

  const draft = await account.readDraft(thread);
  check(
    (await workspace.read(thread)).files[0]?.id === ordinary.file.id &&
      (await workspace.read(channel)).files[0]?.id === channelDraft.file.id &&
      (await timeline.read()).files[0]?.id === channelEdit.file.id &&
      draft.message === saved.draft.message &&
      draft.revision === saved.draft.revision &&
      (await account.readPendingPosts({ ...thread, limit: 10 }))
        .map((row) => row.pendingId)
        .join() === queue.join() &&
      (await other.read()).files.length === 1 &&
      (await reopened.read()).retainedFileIds.join() === desired.join(),
    "closing another editor changed a draft, queue, or attachment owner",
  );
  await workspace.close();
  check(
    (await freshPick) === "cancelled",
    "new picker was still waiting for its own result",
  );
  await rejects(fresh.read(), "unknown_workspace");

  const closing = await openAccountRestConnection(account.basePath, userId);
  const closingWorkspace = await closing.openDraftFileWorkspace();
  const closingEdit = await closingWorkspace.openEdit(rightAddress, []);
  await prepare("heldUpload");
  const [cancelled] = await closingEdit.choose(allowed);
  check(cancelled?.kind === "added", "account close source");
  await closingEdit.startUpload(cancelled.file.id, allowed);
  await control("received", "bridge-hold-3");
  await closing.close();
  await control("closed", "bridge-hold-3");
  await rejects(closingEdit.read(), "unknown_connection");
  const newLogin = await openAccountRestConnection(account.basePath, userId);
  try {
    const newWorkspace = await newLogin.openDraftFileWorkspace();
    const editor = await newWorkspace.openEdit(rightAddress, []);
    check(
      (await editor.read()).files.length === 0,
      "a fresh connection inherited native sources",
    );
  } finally {
    await newLogin.close();
  }
}

export async function checkDraftFileWorkspace(
  account: Account,
  other: Account,
  anonymousRid: number,
  userId: string,
  control: Control,
) {
  await rejects(
    invoke("open_draft_file_workspace", { rid: anonymousRid }),
    "account_unavailable",
  );
  const handle = await invoke<number>("open_draft_file_workspace", {
    rid: account.rid,
  });
  await rejects(
    invoke("read_draft_files", {
      rid: other.rid,
      workspace: handle,
      draft: channel,
    }),
    "unknown_workspace",
  );
  await invoke("close_draft_file_workspace", {
    rid: account.rid,
    workspace: handle,
  });

  const workspace = await account.openDraftFileWorkspace();
  const peer = await account.openDraftFileWorkspace();
  await rejects(
    workspace.choose(channel, { kind: "denied" }),
    "permission_denied",
  );
  await rejects(
    workspace.choose(channel, { kind: "unknown" }),
    "policy_unavailable",
  );
  await rejects(
    workspace.choose(channel, {
      kind: "allowed",
      maxFileBytes: "9223372036854775808",
    }),
    "invalid_upload_policy",
  );
  await prepare("pair");
  const none = await workspace.choose(channel, {
    kind: "allowed",
    maxFileBytes: "0",
  });
  check(
    none.length === 2 && none.every((result) => result.kind === "tooLarge"),
    "zero byte limit",
  );
  await prepare("cancel");
  await rejects(workspace.choose(channel, allowed), "cancelled");
  check(
    (await workspace.read(channel)).files.length === 0,
    "cancel retained a selection",
  );

  await prepare("pair");
  const [slow, fast] = await workspace.choose(channel, allowed);
  check(
    slow?.kind === "added" && fast?.kind === "added",
    "both documents must be selected",
  );
  check(
    slow.file.document.name === "bridge-slow.txt" &&
      fast.file.document.name === "bridge-fast.txt",
    "selection order",
  );
  check(
    Object.keys(slow.file).sort().join(",") === "document,id,upload",
    "unexpected native data",
  );
  check(
    slow.file.document.size === "11" && slow.file.upload.kind === "selected",
    "selected snapshot",
  );
  const ordered = [slow.file.id, fast.file.id];
  check(
    (await workspace.read(thread)).files.length === 0 &&
      (await peer.read(channel)).files.length === 0,
    "draft identity leaked",
  );
  await rejects(
    peer.startUpload(channel, slow.file.id, allowed),
    "unknown_file",
  );
  await rejects(
    workspace.startUpload(thread, slow.file.id, allowed),
    "unknown_file",
  );
  await peer.close();

  await prepare("retry");
  const [interrupted] = await workspace.choose(thread, allowed);
  check(interrupted?.kind === "added", "retry source must be selected");

  const draft = await account.saveDraft({
    ...channel,
    expectedRevision: null,
    message: "Upload from the signed workspace",
  });
  check(draft.kind === "saved", "text revision must be saved");
  const starting = await workspace.startUpload(channel, slow.file.id, allowed);
  check(
    starting.upload.kind === "reading" && starting.upload.bytesRead === "0",
    "initial upload counter",
  );
  await workspace.startUpload(channel, fast.file.id, allowed);
  await control("received", "bridge-slow-1");
  check(
    (await workspace.read(otherChannel)).files.length === 0,
    "another channel must have its own draft",
  );
  const threadFiles = (await workspace.read(thread)).files;
  check(
    threadFiles.length === 1 &&
      threadFiles[0]?.id === interrupted.file.id &&
      threadFiles[0].upload.kind === "selected",
    "thread selection must remain independent of channel upload",
  );
  const fastReceipt = await waitForUpload(
    workspace,
    channel,
    fast.file.id,
    "ready",
  );
  check(
    fastReceipt.name === "confirmed-fast.txt" && fastReceipt.size === "11",
    "server receipt",
  );
  const slowProgress = await waitForUpload(
    workspace,
    channel,
    slow.file.id,
    "processing",
  );
  check(
    slowProgress.bytesRead === "11",
    "returning to the channel must preserve its in-flight upload and counter",
  );
  await rejects(
    workspace.stage(channel, draft.draft.revision, ordered),
    "files_not_ready",
  );
  await control("release-draft-upload", "bridge-slow-1");
  await waitForUpload(workspace, channel, slow.file.id, "ready");
  check(
    (await workspace.read(channel)).files.map((file) => file.id).join(",") ===
      ordered.join(","),
    "completion order changed the selection",
  );
  await rejects(
    workspace.stage(channel, draft.draft.revision, [...ordered].reverse()),
    "files_changed",
  );
  const staged = await workspace.stage(channel, draft.draft.revision, ordered);
  check(
    staged.kind === "created" && staged.draft.message === "",
    "stage must clear the draft",
  );
  const [row] = await account.readPendingPosts({ ...channel, limit: 1 });
  check(
    row?.pendingId === staged.post.pendingId &&
      row.message === "Upload from the signed workspace" &&
      row.files.map((file) => file.id).join(",") ===
        `${"s".repeat(26)},${"f".repeat(26)}` &&
      row.files[1]?.name === "confirmed-fast.txt",
    "reopening the queue did not preserve the selected receipts",
  );
  await rejects(
    workspace.stage(channel, draft.draft.revision, ordered),
    "files_changed",
  );
  check(
    (await workspace.read(channel)).files.length === 0,
    "queued files still in the draft",
  );

  await workspace.startUpload(thread, interrupted.file.id, allowed);
  const failed = await waitForUpload(
    workspace,
    thread,
    interrupted.file.id,
    "failed",
  );
  check(
    failed.failure.kind === "transport" && failed.failure.canRetry,
    "interrupted transfer must be retryable",
  );
  await workspace.startUpload(thread, interrupted.file.id, allowed);
  await waitForUpload(workspace, thread, interrupted.file.id, "ready");
  const reply = await workspace.stage(thread, null, [interrupted.file.id]);
  check(
    reply.kind === "created" &&
      reply.post.message === "" &&
      reply.post.rootId === thread.rootId,
    "queue a file-only reply",
  );

  await prepare("denied");
  const [refused] = await workspace.choose(thread, allowed);
  check(refused?.kind === "added", "denied source must be selected");
  await workspace.startUpload(thread, refused.file.id, allowed);
  const denial = await waitForUpload(
    workspace,
    thread,
    refused.file.id,
    "failed",
  );
  check(
    denial.failure.kind === "permissionDenied" &&
      !denial.failure.canRetry &&
      denial.failure.status === 403,
    "server denial",
  );
  const marker = (await workspace.read(channel)).channelDenial;
  check(
    marker?.status === 403 &&
      marker.revision ===
        (await workspace.read(thread)).channelDenial?.revision,
    "denial must cover the whole channel",
  );
  await rejects(workspace.choose(channel, allowed), "permission_denied");
  check(
    !(await workspace.confirmUploadPolicy(
      channel,
      "00000000-0000-0000-0000-000000000000",
      allowed,
    )),
    "stale denial was cleared",
  );
  check(
    await workspace.confirmUploadPolicy(thread, marker.revision, allowed),
    "verified upload policy should clear the denial",
  );
  check(
    (await workspace.read(channel)).channelDenial === null,
    "denial remained visible",
  );
  await workspace.remove(thread, refused.file.id);

  await prepare("heldUpload");
  const [removing] = await workspace.choose(channel, allowed);
  check(removing?.kind === "added", "cancellation source must be selected");
  await workspace.startUpload(channel, removing.file.id, allowed);
  await control("received", "bridge-hold-1");
  await workspace.remove(channel, removing.file.id);
  await control("closed", "bridge-hold-1");
  check(
    (await workspace.read(channel)).files.length === 0,
    "cancelled tile survived",
  );

  await prepare("heldPicker");
  const first = failure(workspace.choose(channel, allowed));
  const second = failure(workspace.choose(channel, allowed));
  check(
    (await Promise.race([first, second])) === "busy",
    "the pending picker did not reserve its slot",
  );
  await workspace.close();
  check(
    [await first, await second].includes("cancelled"),
    "workspace close did not cancel the picker",
  );
  await rejects(workspace.read(channel), "unknown_workspace");

  const closing = await openAccountRestConnection(account.basePath, userId);
  const uploading = await closing.openDraftFileWorkspace();
  await prepare("heldUpload");
  const [file] = await uploading.choose(channel, allowed);
  check(file?.kind === "added", "closing connection source must be selected");
  await uploading.startUpload(channel, file.file.id, allowed);
  await control("received", "bridge-hold-2");
  await closing.close();
  await control("closed", "bridge-hold-2");
  await rejects(uploading.read(channel), "unknown_connection");
}
