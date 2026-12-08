import { invoke } from "@tauri-apps/api/core";
import {
  type DraftLocation,
  openAccountRestConnection,
} from "../../src/mattermost/native-rest.ts";
import type { TeamSidebar } from "../../src/mattermost/team-sidebar.ts";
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
    | "draftPhoto"
    | "pair"
    | "fast"
    | "retry"
    | "denied"
    | "heldUpload"
    | "cancel"
    | "heldPicker"
    | "latePicker"
    | "observeLatePicker"
    | "releaseLatePicker"
    | "completeLatePicker",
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

export function waitForUpload<K extends Upload["kind"]>(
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

export async function checkDraftCollection(
  account: Account,
  other: Account,
  teamId: string,
  userId: string,
  control: Control,
) {
  const original = await account.readTeamSidebar(teamId);
  const template = original?.data.channels[0];
  if (!original || !template) throw Error("No signed draft collection sidebar");
  const place = { channelId: "draftcollectionprivate".padEnd(26, "0") };
  const root = { ...place, rootId: "draftcollectionthread".padEnd(26, "0") };
  const fileOnly = {
    ...place,
    rootId: "draftcollectionfile".padEnd(26, "0"),
  };
  const blank = { ...place, rootId: "draftcollectionblank".padEnd(26, "0") };
  const message = "  Exact signed text\n";
  const data = {
    ...original.data,
    channels: [
      ...original.data.channels,
      { ...template, id: place.channelId, kind: "P" as const },
    ],
  };
  async function publish(value: TeamSidebar["data"]) {
    const rid = account.rid;
    const load = await invoke<number>("begin_sidebar_load", { rid, teamId });
    check(
      await invoke<boolean>("store_team_sidebar", { rid, load, data: value }),
      "could not publish actual local membership",
    );
  }

  const workspace = await account.openDraftFileWorkspace();
  const peer = await openAccountRestConnection(account.basePath, userId);
  async function membership(change: "join" | "leave") {
    const rid = peer.rid;
    const receipt = await invoke<number | null>(
      "begin_channel_membership_change",
      {
        rid,
        teamId,
        channelId: place.channelId,
        change,
      },
    );
    check(receipt !== null, "expected a confirmed membership receipt");
    try {
      check(
        await invoke<boolean>("apply_channel_membership_change", {
          rid,
          receipt,
        }),
        "did not apply membership proof",
      );
    } finally {
      await invoke<void>("release_channel_membership_change", { rid, receipt });
    }
  }
  const ownRows = async () =>
    (await workspace.readDraftCollection(teamId)).filter(
      (row) => row.channelId === place.channelId,
    );
  let pending: Promise<unknown> | undefined;
  try {
    await control("draft-collection-start", "wire");
    await publish(data);
    for (const [address, text] of [
      [place, message],
      [root, "Reply"],
      [blank, " \t  "],
    ] as const) {
      const saved = await account.saveDraft({
        ...address,
        expectedRevision: (await account.readDraft(address)).revision,
        message: text,
      });
      check(saved.kind === "saved", "could not save the signed text");
    }
    await prepare("pair");
    const pair = await workspace.choose(place, allowed);
    await prepare("fast");
    check(
      (await workspace.choose(fileOnly, allowed))[0]?.kind === "added",
      "could not choose a file-only draft",
    );
    const rows = await ownRows();
    const main = rows.find((row) => row.rootId === null);
    const only = rows.find((row) => row.rootId === fileOnly.rootId);
    const reply = rows.find((row) => row.rootId === root.rootId);
    check(
      rows.length === 3 &&
        main?.message === message &&
        main.files.length === 2 &&
        reply?.message === "Reply" &&
        reply.files.length === 0 &&
        only?.message === "" &&
        only.files.length === 1 &&
        rows.every((row) => typeof row.editedAt === "number") &&
        Object.keys(main).sort().join(",") ===
          "channelId,editedAt,files,message,rootId" &&
        main.files.every(
          (file) =>
            file.size === "11" &&
            Object.keys(file).sort().join(",") === "name,size",
        ) &&
        main.files.map((file) => file.name).join(",") ===
          "bridge-slow.txt,bridge-fast.txt",
      "local collection lost its address, literal text, original metadata or count",
    );
    const plain = (await account.readDraftCollection(teamId)).filter(
      (row) => row.channelId === place.channelId,
    );
    check(
      plain.length === 2 && plain.every((row) => row.files.length === 0),
      "files leaked into a text-only read",
    );
    await prepare("latePicker");
    pending = failure(workspace.choose(place, allowed));
    await waitForPicker("observeLatePicker");
    await membership("leave");
    check((await ownRows()).length === 0, "departed channel has retained rows");
    await membership("join");
    await publish(data);
    await prepare("completeLatePicker");
    check(
      (await pending) === "cancelled",
      "old picker result crossed the membership change",
    );
    pending = undefined;
    const old = pair[0];
    check(
      old?.kind === "added" &&
        (await workspace.read(place)).files.length === 0 &&
        (await workspace.read(fileOnly)).files.length === 0 &&
        (await ownRows()).length === 0,
      "previous selection returned to the reopened editor",
    );
    await rejects(
      workspace.startUpload(place, old.file.id, allowed),
      "unknown_file",
    );
    const revision = (await account.readDraft(place)).revision;
    await rejects(
      workspace.stage(place, revision, [old.file.id]),
      "files_changed",
    );
    await prepare("fast");
    check(
      (await workspace.choose(place, allowed))[0]?.kind === "added",
      "a new selection failed after rejoining",
    );
    check(
      (await ownRows()).length === 1 &&
        (await workspace.read(place)).files.length === 1,
      "current choice disagrees with the next editor",
    );
    const handle = await invoke<number>("open_draft_file_workspace", {
      rid: account.rid,
    });
    await rejects(
      invoke("read_draft_collection", {
        rid: other.rid,
        teamId,
        workspace: handle,
      }),
      "unknown_workspace",
    );
    await invoke("close_draft_file_workspace", {
      rid: account.rid,
      workspace: handle,
    });
    await rejects(
      invoke("read_draft_collection", {
        rid: account.rid,
        teamId,
        workspace: handle,
      }),
      "unknown_workspace",
    );
    await control("draft-collection-finish", "wire");
  } finally {
    await workspace.close();
    await pending;
    await peer.close();
    await publish(original.data);
  }
  await rejects(workspace.readDraftCollection(teamId), "unknown_workspace");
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
  const confirmed = await account.editPublishedPostMessage(left, {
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
  await prepare("draftPhoto");
  const [picked] = await workspace.choose(channel, allowed);
  check(picked?.kind === "added", "Native draft image was not selected");
  const [photo] = (await workspace.read(channel)).files;
  check(
    photo?.workspace !== undefined && photo.id === picked.file.id,
    "Missing scoped draft image",
  );
  const imageOwner = new AbortController();
  try {
    const source = await account.imageSources.acquire(
      { kind: "draft", workspace: photo.workspace, file: photo.id },
      imageOwner.signal,
    );
    const image = new Image();
    image.src = source.url;
    await image.decode();
    check(
      image.naturalWidth === 2 && image.naturalHeight === 1,
      "Draft image lost aspect ratio",
    );
    await workspace.remove(channel, photo.id);
    check(
      (await source.result(imageOwner.signal)) === null,
      "Removed draft still grants access to local image",
    );
  } finally {
    imageOwner.abort();
  }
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
