import { invoke } from "@tauri-apps/api/core";
import { waitFor } from "@testing-library/dom";
import { createComposerFileWorkspace } from "../../src/channels/composer-file-workspace.ts";
import { createWorkingDraftList } from "../../src/channels/working-draft-list.ts";
import { openAccountRestConnection } from "../../src/mattermost/native-rest.ts";
import { waitForUpload } from "./draft-file-workspace.ts";

export async function checkSyncedDrafts(
  basePath: string,
  userId: string,
  observed: (step: string, name: string) => Promise<void>,
) {
  const account = await openAccountRestConnection(basePath, userId);
  const teamId = "t".repeat(26);
  const location = { channelId: "c".repeat(26), rootId: "r".repeat(26) };
  const localText = "Local only";
  let closed = false;
  try {
    const before = await account.readDraft(location);
    const saved = await account.saveDraft({
      ...location,
      expectedRevision: before.revision,
      message: localText,
    });
    if (saved.kind !== "saved") throw Error("Could not save the local draft");
    await account.readDraftCollection(teamId);

    const initial = await account.readSyncedDrafts(teamId);
    if (initial.kind !== "available" || initial.drafts.length)
      throw Error("Expected an empty signed server snapshot");

    if (!(await account.refreshWorkspaceServerPolicy()))
      throw Error("Could not prepare the signed account event route");
    const socket = new AbortController();
    let received!: () => void;
    const ready = new Promise<void>((resolve) => {
      received = resolve;
    });
    const observer = account.observeChannelEvents(async (notice) => {
      if (
        notice.kind === "posts" &&
        notice.changes.some(({ postId }) => postId === location.rootId)
      )
        received();
    }, socket.signal);
    try {
      await Promise.race([
        ready,
        observer.then(() => {
          throw Error("The account observer retired before its receipt");
        }),
      ]);
      const remote = await account.upsertSyncedDraft(location, {
        message: "Signed server draft",
        createAt: 100,
      });
      if (
        remote.kind !== "saved" ||
        remote.draft.userId !== userId ||
        remote.draft.rootId !== location.rootId ||
        remote.draft.createAt !== 100 ||
        remote.draft.updateAt !== 200
      )
        throw Error("Invalid signed server draft");
    } finally {
      socket.abort();
      await observer;
    }
    if ((await account.deleteSyncedDraft(location)).kind !== "deleted")
      throw Error("The stopped observer still owned the draft deletion");

    const controller = new AbortController();
    const reason = new Error("Fixture draft read cancelled");
    const cancelled = account
      .readSyncedDrafts(teamId, controller.signal)
      .catch((error: unknown) => error);
    await observed("received", "synced-draft-user-abort");
    controller.abort(reason);
    await observed("closed", "synced-draft-user-abort");
    if ((await cancelled) !== reason)
      throw Error("A cancelled draft read published a server snapshot");

    const pending = account
      .readSyncedDrafts(teamId)
      .catch((error: unknown) => error);
    await observed("received", "synced-draft-owner-close");
    await account.close();
    closed = true;
    await observed("closed", "synced-draft-owner-close");
    if ((await pending) !== "cancelled")
      throw Error("A retired account accepted a late draft reply");

    const reopened = await openAccountRestConnection(basePath, userId);
    try {
      const current = await reopened.readSyncedDrafts(teamId);
      if (
        current.kind !== "available" ||
        current.drafts.length !== 1 ||
        current.drafts[0].message !== "New connection snapshot" ||
        (await reopened.readDraft(location)).message !== localText
      )
        throw Error(
          "The reopened account did not keep its own draft lifetimes",
        );
    } finally {
      await reopened.close();
    }
  } finally {
    if (!closed) await account.close();
  }
}

type Account = Awaited<ReturnType<typeof openAccountRestConnection>>;
type Observe = (step: string, name: string) => Promise<void>;

export async function checkStoredSyncedDrafts(
  basePath: string,
  userId: string,
  observed: Observe,
) {
  const account = await openAccountRestConnection(basePath, userId);
  try {
    await checkStoredSnapshot(account, observed, userId);
  } finally {
    await account.close();
  }
}

function check(value: unknown, message: string): asserts value {
  if (!value) throw Error(message);
}

async function checkStoredSnapshot(
  account: Account,
  observed: Observe,
  userId: string,
) {
  const team = "t".repeat(26);
  const other = "b".repeat(26);
  const unloaded = "e".repeat(26);
  const channelId = "c".repeat(26);
  const rootId = "r".repeat(26);
  const source = { channelId, rootId };
  const fileOnly = { channelId, rootId: "z".repeat(26) };
  const group = { channelId: "g".repeat(26) };
  check(
    await account.refreshJoinedTeams(),
    "No signed team directory for storage",
  );
  for (const teamId of [team, other, unloaded])
    check(
      await account.refreshTeamSidebar(teamId),
      "No signed team catalog for storage",
    );
  check(
    (await account.readStoredSyncedDrafts(team)).kind === "unloaded",
    "Cold storage default must be unloaded",
  );
  const composer = await account.readDraft(source);
  check(
    await account.refreshStoredSyncedDrafts(team),
    "No first stored signed snapshot",
  );
  const fresh = await openAccountRestConnection(account.basePath, userId);
  let workspace:
    | Awaited<ReturnType<Account["openDraftFileWorkspace"]>>
    | undefined;
  try {
    workspace = await account.openDraftFileWorkspace();
    await invoke<void>("prepare_draft_picker_fixture", { choice: "fast" });
    const [picked] = await workspace.choose(source, {
      kind: "allowed",
      maxFileBytes: "10000000",
    });
    check(
      picked?.kind === "added",
      "Could not select a local source for the draft",
    );
    const selection = await workspace.read(source);
    await invoke<void>("prepare_draft_picker_fixture", { choice: "fast" });
    check(
      (
        await workspace.choose(fileOnly, {
          kind: "allowed",
          maxFileBytes: "10000000",
        })
      )[0]?.kind === "added",
      "The work source needs a real selected file at its second address",
    );
    const localAddress = await workspace.readWorkingDraft(team, source);
    const publicAddress = { channelId };
    const oldPublic = (await fresh.readWorkingDraft(team, publicAddress)).draft;
    check(
      oldPublic?.origin === "server" && oldPublic.serverVersion,
      "Expected a specific version of the first public draft",
    );
    const countBeforeLocalEdit = (await fresh.readWorkingDrafts(team)).drafts
      .length;
    const whitespace = " \t\n\u00a0\uFEFF";
    const blank = await account.saveDraft({
      ...group,
      expectedRevision: (await account.readDraft(group)).revision,
      message: whitespace,
    });
    check(blank.kind === "saved", "Could not save the later local input");
    const [groupList, groupRead, groupLocal, legacyList] = await Promise.all([
      fresh.readWorkingDrafts(team),
      fresh.readWorkingDraft(team, group),
      fresh.readDraft(group),
      fresh.readDraftCollection(team),
    ]);
    const [groupRow, duplicateGroup] = groupList.drafts.filter(
      (row) => row.channelId === group.channelId && row.rootId === null,
    );
    check(
      groupList.drafts.length === countBeforeLocalEdit &&
        duplicateGroup === undefined &&
        groupRow?.origin === "local" &&
        groupRow.message === whitespace &&
        groupRow.serverAlternative?.message === "Shared group A" &&
        groupRead.draft?.origin === "local" &&
        groupRead.draft.local.message === whitespace &&
        groupRead.draft.local.revision === blank.draft.revision &&
        groupRead.draft.serverDraft?.message === "Shared group A" &&
        groupLocal.message === whitespace &&
        groupLocal.revision === blank.draft.revision &&
        !legacyList.some((row) => row.channelId === group.channelId),
      "One working row must carry the meaningful alternative and keep the literal local input",
    );
    const localList = await workspace.readWorkingDrafts(team);
    const reply = localList.drafts.find((row) => row.rootId === rootId);
    check(
      localAddress.draft?.origin === "local" &&
        localAddress.draft.local.message === composer.message &&
        localAddress.files.length === 1 &&
        localAddress.draft.serverDraft?.message === "Reply A" &&
        reply?.origin === "local" &&
        reply.serverAlternative?.fileCount === 1,
      "Conflict and selected file must agree at the same address in both views",
    );
    check(
      (await fresh.readWorkingDraft(team, fileOnly)).draft?.origin ===
        "empty" &&
        (await workspace.readWorkingDraft(team, fileOnly)).draft?.origin ===
          "local" &&
        localList.drafts.some(
          (row) =>
            row.rootId === fileOnly.rootId &&
            row.origin === "local" &&
            row.fileCount === 1,
        ),
      "A file-only draft is visible to the selecting workspace",
    );
    const snapshot = await fresh.readStoredSyncedDrafts(team);
    check(
      snapshot.kind === "available" &&
        snapshot.drafts.map((row) => row.message).join() ===
          "Public A,Reply A,Shared direct A,Shared group A",
      "The fresh native handle did not get all four kinds of stored records",
    );
    const addressed = await fresh.readStoredSyncedDrafts(team, source);
    check(
      addressed.kind === "available" && addressed.drafts.length === 1,
      "Addressed draft read lacked its scoped root",
    );
    const [row] = addressed.drafts;
    check(
      row.createAt === 100 &&
        row.updateAt === 204 &&
        row.type === "custom_draft_fixture" &&
        JSON.stringify(row.props) === '{"exact":[0,false,null]}' &&
        row.fileIds[0] === "i".repeat(26) &&
        row.metadata?.files?.[0]?.name === "fixture.txt" &&
        row.priority?.priority === "important",
      "Stored draft lost signed metadata or its times",
    );
    check(
      (await fresh.readStoredSyncedDrafts(unloaded)).kind === "unloaded",
      "An unobserved team became empty",
    );
    const slow = account.refreshStoredSyncedDrafts(team);
    await observed("received", "synced-draft-storage-race");
    const cleared = await account.saveDraft({
      ...source,
      expectedRevision: composer.revision,
      message: "",
    });
    check(
      cleared.kind === "saved" && cleared.draft.clearedBySubmission === false,
      "Could not clear the composer while the signed request was pending",
    );
    check(
      await fresh.refreshStoredSyncedDrafts(other),
      "Could not publish the later other-team draft observation",
    );
    await observed("release-synced-draft-storage", "");
    check(
      await slow,
      "The late snapshot should still apply to regular channels in A",
    );

    const resultA = await account.readStoredSyncedDrafts(team);
    check(
      resultA.kind === "available" &&
        resultA.drafts.map((draft) => draft.message).join() ===
          "New public A,Shared group B",
      "The late other-team response replaced a shared draft or revived an absent one",
    );
    check(
      !(await fresh.clearWorkingServerDraft(
        team,
        publicAddress,
        oldPublic.local.revision,
        oldPublic.serverVersion,
      )),
      "A stale clear could discard a replacement observed in another connection",
    );
    const newPublic = (await fresh.readWorkingDraft(team, publicAddress)).draft;
    await invoke<void>("prepare_draft_picker_fixture", { choice: "fast" });
    const [lateFile] = await workspace.choose(publicAddress, {
      kind: "allowed",
      maxFileBytes: "10000000",
    });
    check(lateFile?.kind === "added", "Expected a file chosen after the read");
    check(
      newPublic?.origin === "server" &&
        newPublic.serverDraft?.message === "New public A" &&
        newPublic.serverVersion &&
        (await fresh.clearWorkingServerDraft(
          team,
          publicAddress,
          newPublic.local.revision,
          newPublic.serverVersion,
        )),
      "An explicit clear must apply to the exact current version",
    );
    const observedPublic = await account.readStoredSyncedDrafts(
      team,
      publicAddress,
    );
    check(
      (await account.readWorkingDraft(team, publicAddress)).draft?.origin ===
        "empty" &&
        observedPublic.kind === "available" &&
        observedPublic.drafts[0]?.message === "New public A",
      "Confirmed clear changes the working projection and keeps the observation",
    );
    const selectionAfterClear = await workspace.readWorkingDraft(
      team,
      publicAddress,
    );
    check(
      selectionAfterClear.draft?.origin === "local" &&
        selectionAfterClear.draft.serverDraft === null &&
        selectionAfterClear.files.length === 1 &&
        selectionAfterClear.files[0].id === lateFile.file.id,
      "Explicitly clearing the observed server version changed the file chosen in another workspace",
    );
    check(
      await account.refreshStoredSyncedDrafts(team),
      "Team denial was not persisted",
    );
    const denied = await account.readStoredSyncedDrafts(team, group);
    const allowed = await fresh.readStoredSyncedDrafts(other, group);
    check(
      denied.kind === "forbidden" &&
        allowed.kind === "available" &&
        allowed.drafts[0]?.message === "Shared group B",
      "Team denial affected the wrong scope",
    );
    check(
      await fresh.refreshStoredSyncedDrafts(other),
      "Installation disablement was not persisted",
    );
    const disabled = await account.readStoredSyncedDrafts(other);
    check(
      disabled.kind === "disabled" && disabled.scope === "installation",
      "A confirmed installation disable must revoke cold access",
    );
    const workingAfterDenial = await workspace.readWorkingDraft(team, source);
    check(
      workingAfterDenial.server.kind === "disabled" &&
        workingAfterDenial.draft?.origin === "local" &&
        workingAfterDenial.draft.local.message === "" &&
        workingAfterDenial.draft.serverDraft === null &&
        workingAfterDenial.files.length === 1 &&
        (await workspace.readWorkingDraft(other, source)).draft === null,
      "A disabled server source retains only current local work in scope",
    );
    check(
      JSON.stringify(await account.readDraft(source)) ===
        JSON.stringify(cleared.draft),
      "The server snapshot changed the local composer draft",
    );
    check(
      JSON.stringify(await workspace.read(source)) ===
        JSON.stringify(selection),
      "The server snapshot changed the local selected file",
    );
    check(
      await account.refreshStoredSyncedDrafts(team),
      "Could not restore the accepted source before process restart",
    );
    const list = createWorkingDraftList((issue) => {
      throw Error(`Working draft listener lost its owner: ${issue}`);
    });
    const observedWorkspace = workspace;
    const files = createComposerFileWorkspace(
      async () => observedWorkspace,
      () => {},
      team,
    );
    const closeList = list.open(
      { account, teamId: team, files, recheckCatalog() {} },
      { online: false, catalog: null },
    );
    let updates = 0;
    const unsubscribe = account.subscribeToDraftChanges(() => updates++);
    const observation: DraftObservation = {
      updates: () => updates,
      row: (channelId, rootId = null) =>
        list
          .getSnapshot(account, team)
          ?.value?.drafts.find(
            (entry) => entry.channelId === channelId && entry.rootId === rootId,
          ),
      reopen: () => list.reopen(account, team),
    };
    try {
      await checkAdoptedWorkingDraft(
        account,
        fresh,
        workspace,
        team,
        observation,
      );
      await checkRetainedDraftRemoval(fresh, workspace, team, observation);
    } finally {
      unsubscribe();
      closeList?.();
    }
    await checkWorkingDraftRestart(account);
    console.log(
      "Signed stored drafts verified two scopes, delayed reads, cold storage, typed refusal and disablement.",
    );
  } finally {
    await Promise.all([workspace?.close(), fresh.close()]);
  }
}

type DraftWorkspace = Awaited<ReturnType<Account["openDraftFileWorkspace"]>>;
type ObservedDraft = Awaited<
  ReturnType<DraftWorkspace["readWorkingDrafts"]>
>["drafts"][number];
type DraftObservation = {
  updates: () => number;
  row: (channelId: string, rootId?: string | null) => ObservedDraft | undefined;
  reopen: () => void;
};

async function checkAdoptedWorkingDraft(
  account: Account,
  other: Account,
  workspace: DraftWorkspace,
  team: string,
  observation: DraftObservation,
) {
  const location = { channelId: "f".repeat(26) };
  const displayed = (await workspace.readWorkingDraft(team, location)).draft;
  check(displayed?.serverVersion, "Missing confirmed continuation candidate");
  const version = displayed.serverVersion;
  const observed = (await workspace.readWorkingDrafts(team)).drafts.find(
    (row) => row.channelId === location.channelId,
  );
  check(
    observed?.fileCount === 2 && observed.serverVersion === version,
    "The rendered draft address and its presented version disagreed",
  );
  await invoke<void>("prepare_draft_picker_fixture", { choice: "fast" });
  const [selection] = await workspace.choose(location, {
    kind: "allowed",
    maxFileBytes: "10000000",
  });
  check(selection?.kind === "added", "Missing an independent device file");
  const beforeAdoption = observation.updates();
  check(
    (
      await workspace.adoptWorkingServerDraft(
        team,
        location,
        displayed.local.revision,
        version,
        [],
      )
    ).kind === "conflict",
    "A stale selection replaced the continued draft",
  );
  const local = await other.saveDraft({
    ...location,
    expectedRevision: displayed.local.revision,
    message: "Another window saved this draft",
  });
  check(
    local.kind === "saved",
    "A second connection could not write its editor",
  );
  const selected = [selection.file.id];
  check(
    (
      await workspace.adoptWorkingServerDraft(
        team,
        location,
        displayed.local.revision,
        version,
        selected,
      )
    ).kind === "conflict",
    "A stale local revision replaced another window's draft",
  );
  check(
    observation.updates() === beforeAdoption,
    "An adoption conflict notified the working list",
  );
  const adopted = await workspace.adoptWorkingServerDraft(
    team,
    location,
    local.draft.revision,
    version,
    selected,
  );
  check(
    adopted.kind === "adopted" &&
      adopted.draft.adopted?.files[0]?.id === "j".repeat(26) &&
      adopted.draft.adopted?.files[0]?.name === null &&
      adopted.draft.adopted?.files[0]?.size === null &&
      adopted.draft.adopted?.files[1]?.id === "i".repeat(26) &&
      adopted.draft.adopted?.files[1]?.name === "fixture.txt" &&
      adopted.draft.adopted?.files[1]?.size === 37 &&
      adopted.draft.adopted.priority?.persistentNotifications === true &&
      adopted.draft.adopted.priority.requestedAck === false &&
      (await workspace.read(location)).files[0]?.id === selected[0] &&
      JSON.stringify(await other.readDraft(location)) ===
        JSON.stringify(adopted.draft),
    "The confirmed content, unknown details or selected file did not survive adoption",
  );
  check(
    observation.updates() === beforeAdoption + 1,
    "Adoption must notify once",
  );
  await waitFor(() => {
    const row = observation.row(location.channelId);
    check(
      row?.origin === "local" &&
        row.message === adopted.draft.message &&
        row.fileCount === 3 &&
        !row.serverAlternative,
      "The open list did not read the confirmed adoption",
    );
  });
  check(
    (
      await workspace.clearWorkingDraft(
        team,
        location,
        adopted.draft.revision,
        [],
      )
    ).kind === "conflict",
    "Stale explicit deletion cleared a later file selection",
  );
  check(
    observation.updates() === beforeAdoption + 1,
    "A discard conflict notified the working list",
  );
  const readCount = async () =>
    (await workspace.readWorkingDrafts(team)).drafts.find(
      (row) => row.channelId === location.channelId,
    )?.fileCount;
  check((await readCount()) === 3, "A file without a server ID is counted");
  const started = await workspace.startUpload(location, selected[0], {
    kind: "allowed",
    maxFileBytes: "10000000",
  });
  check(started.upload.kind === "reading", "The selected file must upload");
  const uploaded = await waitForUpload(
    workspace,
    location,
    selected[0],
    "ready",
  );
  check(
    uploaded.id === "i".repeat(26) && (await readCount()) === 2,
    "A shared uploaded ID should count once",
  );
  const edited = await other.saveDraft({
    ...location,
    expectedRevision: adopted.draft.revision,
    message: "Edited signed working draft",
  });
  check(
    edited.kind === "saved" && edited.draft.revision,
    "The ordinary editor could not update the adopted draft",
  );
  const first = await workspace.submit(
    location,
    edited.draft.revision,
    selected,
  );
  check(
    first.kind === "sending",
    "The normal outbox did not stage the adopted draft",
  );
  check(
    (await first.completion).kind === "unconfirmed",
    "A lost acknowledgement became success",
  );
  const next = await other.saveDraft({
    ...location,
    expectedRevision: first.draft.revision,
    message: "A newer editor draft",
  });
  check(next.kind === "saved", "Another window could not write after staging");
  const retry = await other.resendPost(
    { pendingId: first.post.pendingId, attempt: first.post.attempt },
    { kind: "despiteUnknownDelivery" },
  );
  check(
    retry.kind === "sending" && (await retry.completion).kind === "accepted",
    "Explicit retry did not send the persisted version",
  );
  check(
    JSON.stringify(await other.readDraft(location)) ===
      JSON.stringify(next.draft),
    "Completing the earlier send replaced the newer editor draft",
  );
  observation.reopen();
  await waitFor(() =>
    check(
      observation.row(location.channelId)?.message === next.draft.message,
      "The open list did not read the latest other-window editor draft",
    ),
  );
  const beforeDiscard = observation.updates();
  const deletion = await workspace.clearWorkingDraft(
    team,
    location,
    next.draft.revision,
    [],
  );
  check(
    deletion.kind === "cleared",
    "Could not clear the current workspace draft",
  );
  check(
    observation.updates() === beforeDiscard + 1,
    "Discard must notify once",
  );
  await waitFor(() =>
    check(
      !observation.row(location.channelId),
      "The open list kept the discarded draft",
    ),
  );
  console.log(
    "The signed working draft observer published adopt and discard once and ignored conflicts.",
  );
  await checkRetainedPublication(account);
  console.log(
    "Signed working draft verified adoption, shared file identity, complete delivery and retry.",
  );
}

async function checkRetainedPublication(account: Account) {
  const [post] = await account.readPendingPosts({
    channelId: "f".repeat(26),
    limit: 2,
  });
  check(
    post?.message === "Edited signed working draft" &&
      post.attempt === 2 &&
      post.confirmedPostId === "o".repeat(26) &&
      post.files.map(({ id }) => id).join() ===
        ["j".repeat(26), "i".repeat(26)].join() &&
      post.files[0].name === null &&
      post.files[0].size === null &&
      post.publication?.priority?.persistentNotifications === true &&
      post.publication?.priority?.requestedAck === false,
    "Restoring the queue lost the complete adopted publication",
  );
}

async function checkRetainedDraftRemoval(
  observer: Account,
  workspace: DraftWorkspace,
  team: string,
  observation: DraftObservation,
) {
  const location = { channelId: "c".repeat(26), rootId: "w".repeat(26) };
  const [unknown, described] = ["j".repeat(26), "i".repeat(26)];
  const shown = (await workspace.readWorkingDraft(team, location)).draft;
  check(shown?.serverVersion, "Missing attachment-only reply");
  const adopted = await workspace.adoptWorkingServerDraft(
    team,
    location,
    shown.local.revision,
    shown.serverVersion,
    [],
  );
  check(
    adopted.kind === "adopted" &&
      adopted.draft.adopted?.files.map(({ id }) => id).join() ===
        [unknown, described].join(),
    "Could not adopt the attachment-only reply",
  );
  const visible = () => observation.row(location.channelId, location.rootId);
  await waitFor(() =>
    check(
      visible()?.fileCount === 2,
      "The open list lost the currently adopted files",
    ),
  );
  const before = observation.updates();
  const updated = await workspace.removeRetainedWorkingDraftFile(
    team,
    location,
    adopted.draft.revision,
    [],
    described,
  );
  check(
    updated.kind === "updated" &&
      updated.files.length === 0 &&
      updated.draft.adopted?.files.length === 1 &&
      updated.draft.adopted.files[0]?.id === unknown &&
      updated.draft.adopted.files[0]?.name === null &&
      updated.draft.adopted.files[0]?.size === null &&
      JSON.stringify(updated.draft.adopted.props) ===
        JSON.stringify({ clean: [0, false, null] }) &&
      JSON.stringify(await observer.readDraft(location)) ===
        JSON.stringify(updated.draft),
    "The same signed operation must persist the remaining ready file and properties",
  );
  check(
    observation.updates() === before + 1,
    "Retained removal must notify once",
  );
  await waitFor(() =>
    check(
      visible()?.fileCount === 1,
      "The open list kept the removed attachment",
    ),
  );
  const stale = await workspace.removeRetainedWorkingDraftFile(
    team,
    location,
    adopted.draft.revision,
    [],
    unknown,
  );
  check(stale.kind === "conflict", "An older revision removed another file");
  const bad = await workspace
    .removeRetainedWorkingDraftFile(
      team,
      location,
      updated.draft.revision,
      [],
      "invalid",
    )
    .catch((error: unknown) => error);
  check(
    bad === "invalid_draft" && observation.updates() === before + 1,
    "A conflict or invalid change notified the open list",
  );
  const empty = await workspace.removeRetainedWorkingDraftFile(
    team,
    location,
    updated.draft.revision,
    [],
    unknown,
  );
  check(
    empty.kind === "updated" &&
      empty.draft.adopted === undefined &&
      empty.files.length === 0 &&
      (await observer.readWorkingDraft(team, location)).draft?.origin ===
        "empty",
    "Removing the final retained file did not clear the local reply",
  );
  check(
    observation.updates() === before + 2,
    "Final retained removal must notify once",
  );
  await waitFor(() =>
    check(!visible(), "The open list kept the emptied reply"),
  );
  console.log(
    "Signed retained draft removal notified the open list only after each confirmed update.",
  );
}

export async function checkRestoredWorkingDrafts(
  basePath: string,
  userId: string,
) {
  const account = await openAccountRestConnection(basePath, userId);
  try {
    await checkWorkingDraftRestart(account);
    await checkRetainedPublication(account);
  } finally {
    await account.close();
  }
}

async function checkWorkingDraftRestart(account: Account) {
  const team = "t".repeat(26);
  const channelId = "c".repeat(26);
  const rootId = "r".repeat(26);
  const list = await account.readWorkingDrafts(team);
  const root = await account.readWorkingDraft(team, { channelId, rootId });
  const channel = await account.readWorkingDraft(team, { channelId });
  const spaces = await account.readWorkingDraft(team, {
    channelId,
    rootId: "y".repeat(26),
  });
  const removed = await account.readWorkingDraft(team, {
    channelId,
    rootId: "w".repeat(26),
  });
  check(
    list.server.kind === "available" &&
      list.drafts.length === 2 &&
      removed.draft?.origin === "empty" &&
      removed.draft.local.adopted === undefined &&
      removed.draft.serverDraft === null &&
      removed.files.length === 0 &&
      list.drafts.some(
        (row) =>
          row.rootId === rootId &&
          row.origin === "empty" &&
          row.serverAlternative?.fileCount === 1,
      ) &&
      list.drafts.some(
        (row) =>
          row.rootId === "x".repeat(26) &&
          row.origin === "server" &&
          row.fileCount === 1,
      ) &&
      spaces.draft?.serverDraft?.message === " \t\n\u00a0\uFEFF" &&
      root.draft?.origin === "empty" &&
      root.draft.local.message === "" &&
      root.draft.serverDraft?.message === "Reply A" &&
      root.draft.serverDraft.fileIds.join() === "i".repeat(26) &&
      root.files.length === 0 &&
      channel.draft?.origin === "empty" &&
      channel.draft.serverDraft === null,
    "The working source lost its signed snapshot or restored an already cleared version",
  );
}
