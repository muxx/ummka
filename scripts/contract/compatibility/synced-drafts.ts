import assert from "node:assert/strict";
import {
  ChannelsApi,
  Configuration,
  type Draft,
  DraftsApi,
  type DraftUpsertRequest,
  ResponseError,
} from "../../../vendor/mattermost/index.js";
import { checkAccountSyncedDrafts } from "./account-synced-drafts.ts";
import { checkDraftEventFanout } from "./draft-events.ts";
import { subscribe } from "./event-stream.ts";
import { uploadFixtureFile } from "./file-upload.ts";

type Account = { id: string; token: string };

export async function checkSyncedDrafts(
  basePath: string,
  version: string,
  create: (route: string, body: object, token?: string) => Promise<Response>,
  admin: Account,
  owner: Account,
  peer: Account,
  target: { teamId: string; channelId: string; rootId: string; dmId: string },
) {
  const { teamId, channelId, rootId, dmId } = target;
  const config = (accessToken: string) =>
    new Configuration({ basePath, accessToken });
  const drafts = new DraftsApi(config(owner.token));
  const peerDrafts = new DraftsApi(config(peer.token));
  const group = await new ChannelsApi(config(owner.token)).createGroupChannel({
    requestBody: [peer.id, admin.id],
  });
  assert.equal(group.type, "G");
  assert.ok(group.id);
  const otherTeam = await (
    await create(
      "teams",
      { name: "draft-team", display_name: "Draft team", type: "O" },
      admin.token,
    )
  ).json();
  const inaccessibleTeam = await (
    await create(
      "teams",
      { name: "draft-private", display_name: "Draft private", type: "I" },
      admin.token,
    )
  ).json();
  await create(
    `teams/${otherTeam.id}/members`,
    { team_id: otherTeam.id, user_id: owner.id },
    admin.token,
  );

  const headers = {
    Authorization: `Bearer ${admin.token}`,
    "Content-Type": "application/json",
  };
  const fullConfig = await fetch(`${basePath}/api/v4/config`, { headers });
  assert.equal(fullConfig.status, 200);
  const originallyAllowed: unknown = (await fullConfig.json()).ServiceSettings
    .AllowSyncedDrafts;
  assert.ok(typeof originallyAllowed === "boolean");
  async function configure(allow: boolean) {
    const response = await fetch(`${basePath}/api/v4/config/patch`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ ServiceSettings: { AllowSyncedDrafts: allow } }),
    });
    assert.equal(response.status, 200);
    await response.body?.cancel();
  }

  const list = { userId: "me", teamId };
  const address = { userId: "me", channelId };
  async function confirm(
    draftUpsertRequest: DraftUpsertRequest,
    connectionId?: string,
  ) {
    const response = await drafts.upsertDraftRaw({
      draftUpsertRequest,
      connectionId,
    });
    assert.equal(response.raw.status, 201);
    const saved = await response.value();
    assert.ok(saved);
    assert.equal(saved.userId, owner.id);
    assert.equal(saved.channelId, draftUpsertRequest.channelId);
    assert.equal(saved.rootId, draftUpsertRequest.rootId ?? "");
    assert.equal(saved.message, draftUpsertRequest.message);
    assert.equal(saved.deleteAt, 0);
    assert.ok(saved.createAt && saved.createAt > 0);
    assert.ok(saved.updateAt && saved.updateAt >= saved.createAt);
    return saved;
  }

  async function expectRefusal(
    operation: Promise<unknown>,
    status: number,
    id?: string,
  ) {
    await operation.then(
      () => assert.fail(`Expected draft HTTP ${status}`),
      async (error: unknown) => {
        assert.ok(error instanceof ResponseError);
        assert.equal(error.response.status, status);
        if (id) assert.equal((await error.response.json()).id, id);
      },
    );
  }

  try {
    await configure(true);
    const empty = await drafts.getDraftsRaw(list);
    assert.equal(empty.raw.status, 200);
    assert.equal(await empty.raw.clone().json(), null);
    assert.equal(await empty.value(), null);
    await expectRefusal(
      drafts.getDrafts({ ...list, teamId: inaccessibleTeam.id }),
      403,
    );
    assert.equal(await peerDrafts.getDrafts(list), null);

    const localCreateAt = Date.UTC(2020, 0, 2, 3, 4, 5);
    const suppliedUpdateAt = localCreateAt + 500;
    const rawWrite = await fetch(`${basePath}/api/v4/drafts`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${owner.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        channel_id: channelId,
        root_id: rootId,
        message: "Locally created reply",
        create_at: localCreateAt,
        update_at: suppliedUpdateAt,
      }),
    });
    assert.equal(rawWrite.status, 201);
    const rawDraft = await rawWrite.json();
    assert.equal(rawDraft.create_at, localCreateAt);
    assert.ok(rawDraft.update_at > suppliedUpdateAt);
    const [rawRow] = (await drafts.getDrafts(list)) ?? [];
    assert.equal(rawRow?.rootId, rootId);
    assert.equal(rawRow?.createAt, localCreateAt);
    assert.equal(rawRow?.updateAt, rawDraft.update_at);
    assert.equal(
      (await drafts.deleteDraftForThread({ ...address, threadId: rootId }))
        .status,
      "OK",
    );
    console.log(
      `Mattermost ${version} raw POST 201 preserved creation time ${localCreateAt} and replaced supplied update time ${suppliedUpdateAt} with ${rawDraft.update_at}, both confirmed by GET.`,
    );

    const fileId = await uploadFixtureFile(
      basePath,
      { Authorization: `Bearer ${owner.token}` },
      channelId,
      "draft-proof.txt",
      "draft attachment",
    );
    const channelDraft = {
      channelId,
      createAt: localCreateAt,
      message: "Original channel draft",
      fileIds: [fileId],
      priority: {
        priority: "urgent",
        requestedAck: true,
        persistentNotifications: false,
      },
      props: { source: "compatibility", detail: { number: 2 } },
      type: "custom_draft",
    } satisfies DraftUpsertRequest & { createAt: number };
    const checkFiles = (draft: Draft) => {
      assert.deepEqual(draft.fileIds, [fileId]);
      assert.deepEqual(
        draft.metadata?.files?.map((file) => [file.id, file.name]),
        [[fileId, "draft-proof.txt"]],
      );
      assert.deepEqual(draft.priority, channelDraft.priority);
      assert.deepEqual(draft.props, channelDraft.props);
      assert.equal(
        draft.type,
        version === "12.1.0" ? "custom_draft" : undefined,
      );
    };

    // Read both sockets through a marker sent later on the same channel.
    // This proves the header omits only the originating connection, without a quiet-time wait.
    const origin = subscribe(basePath, owner.token, "", 0);
    const other = subscribe(basePath, owner.token, "", 0);
    async function nextDraft(
      stream: typeof origin,
      event: "draft_created" | "draft_deleted",
    ) {
      const frame = await stream.until(
        (value) =>
          value.event === event && value.broadcast?.channel_id === channelId,
      );
      assert.ok(frame.data?.draft);
      const draft = JSON.parse(frame.data.draft);
      assert.equal(draft.user_id, owner.id);
      assert.equal(draft.channel_id, channelId);
      return { rootId: draft.root_id, message: draft.message };
    }
    try {
      const [hello, otherHello] = await Promise.all(
        [origin, other].map((socket) =>
          socket.until((frame) => frame.event === "hello"),
        ),
      );
      const connectionId = hello.data?.connection_id;
      assert.ok(
        connectionId && connectionId !== otherHello.data?.connection_id,
      );
      const initial = await confirm(channelDraft, connectionId);
      const [initialRow] = (await drafts.getDrafts(list)) ?? [];
      assert.deepEqual(
        [initial.createAt, initialRow?.createAt],
        [localCreateAt, localCreateAt],
        "Generated POST must preserve the local creation time in its response and the stored row",
      );
      assert.ok(initial.updateAt && initial.updateAt > suppliedUpdateAt);
      assert.equal(initialRow?.updateAt, initial.updateAt);
      checkFiles(initial);
      assert.deepEqual(await nextDraft(other, "draft_created"), {
        rootId: "",
        message: channelDraft.message,
      });

      const replyDraft = await confirm({
        channelId,
        rootId,
        message: "Reply draft",
      });
      const replyEvent = { rootId, message: "Reply draft" };
      assert.deepEqual(await nextDraft(origin, "draft_created"), replyEvent);
      assert.deepEqual(await nextDraft(other, "draft_created"), replyEvent);
      const otherCreationTime = localCreateAt + 1000;
      const updated = await confirm({
        ...channelDraft,
        createAt: otherCreationTime,
        message: "Edited channel draft",
      });
      // Conflict updates keep the first creation time in storage. The response
      // itself still describes the accepted request.
      assert.equal(updated.createAt, otherCreationTime);
      const editedEvent = { rootId: "", message: "Edited channel draft" };
      assert.deepEqual(await nextDraft(origin, "draft_created"), editedEvent);
      assert.deepEqual(await nextDraft(other, "draft_created"), editedEvent);
      checkFiles(updated);

      const listed = await drafts.getDrafts(list);
      assert.equal(listed?.length, 2);
      const channelRow = listed?.find((draft) => draft.rootId === "");
      assert.ok(channelRow);
      assert.equal(channelRow.channelId, channelId);
      assert.equal(channelRow.userId, owner.id);
      assert.equal(channelRow.message, "Edited channel draft");
      assert.equal(channelRow.createAt, initial.createAt);
      assert.equal(channelRow.updateAt, updated.updateAt);
      checkFiles(channelRow);
      const replyRow = listed?.find((draft) => draft.rootId === rootId);
      assert.ok(replyRow);
      assert.equal(replyRow.channelId, channelId);
      assert.equal(replyRow.userId, owner.id);
      assert.equal(replyRow.message, "Reply draft");
      assert.equal(replyRow.createAt, replyDraft.createAt);
      assert.equal(replyRow.updateAt, replyDraft.updateAt);

      const peerWrite = await peerDrafts.upsertDraft({
        draftUpsertRequest: { channelId, message: "Peer's independent draft" },
      });
      assert.equal(peerWrite?.userId, peer.id);
      const peerList = await peerDrafts.getDrafts(list);
      assert.deepEqual(
        peerList?.map(({ userId, message }) => [userId, message]),
        [[peer.id, "Peer's independent draft"]],
      );
      assert.deepEqual(
        await drafts.getDrafts({ ...list, userId: peer.id }),
        listed,
      );

      const deleted = await drafts.deleteDraftRaw({ ...address, connectionId });
      assert.equal(deleted.raw.status, 200);
      assert.equal((await deleted.value()).status, "OK");
      assert.equal((await nextDraft(other, "draft_deleted")).rootId, "");
      assert.deepEqual(
        (await drafts.getDrafts(list))?.map((draft) => draft.rootId),
        [rootId],
      );
      const thread = { ...address, threadId: rootId };
      assert.equal((await drafts.deleteDraftForThread(thread)).status, "OK");
      assert.equal((await nextDraft(origin, "draft_deleted")).rootId, rootId);
      assert.equal((await nextDraft(other, "draft_deleted")).rootId, rootId);
      assert.equal((await drafts.deleteDraft(address)).status, "OK");
      assert.equal((await drafts.deleteDraftForThread(thread)).status, "OK");
      assert.equal(await drafts.getDrafts(list), null);
      assert.deepEqual(await peerDrafts.getDrafts(list), peerList);
    } finally {
      await Promise.all([origin.close(), other.close()]);
    }

    await checkDraftEventFanout(
      basePath,
      version,
      owner,
      peer,
      channelId,
      rootId,
    );

    await checkAccountSyncedDrafts(
      basePath,
      version,
      owner,
      peer,
      {
        teamId,
        inaccessibleTeamId: inaccessibleTeam.id,
        otherTeamId: otherTeam.id,
        channelId,
        rootId,
        dmId,
        groupId: group.id,
        fileId,
      },
      configure,
    );

    await confirm({
      channelId: dmId,
      message: "Team-independent direct draft",
    });
    await confirm({
      channelId: group.id,
      message: "Team-independent group draft",
    });
    await confirm({ channelId, message: "Only in its own team" });
    async function channelIds(teamId: string) {
      return (await drafts.getDrafts({ userId: "me", teamId }))
        ?.map((draft) => draft.channelId)
        .sort();
    }
    assert.deepEqual(
      await channelIds(teamId),
      [channelId, dmId, group.id].sort(),
    );
    assert.deepEqual(await channelIds(otherTeam.id), [dmId, group.id].sort());

    // An empty message deletes the stored draft even when it carries file IDs.
    const cleared = await drafts.upsertDraftRaw({
      draftUpsertRequest: { channelId, message: "", fileIds: [fileId] },
    });
    assert.equal(cleared.raw.status, 201);
    assert.equal(await cleared.raw.clone().json(), null);
    assert.equal(await cleared.value(), null);
    assert.deepEqual(await channelIds(teamId), [dmId, group.id].sort());

    await configure(false);
    for (const operation of [
      () => drafts.getDrafts(list),
      () =>
        drafts.upsertDraft({
          draftUpsertRequest: { channelId, message: "Disabled" },
        }),
      () => drafts.deleteDraft(address),
      () => drafts.deleteDraftForThread({ ...address, threadId: rootId }),
    ]) {
      await expectRefusal(operation(), 501, "api.drafts.disabled.app_error");
    }
  } finally {
    await configure(originallyAllowed);
  }
  console.log(
    `Mattermost ${version} verified signed draft write/read/delete, JSON null, owner and team scope, cross-team D/G, attachments, priority, version-specific type, WebSocket connection omission, and disabled 501.`,
  );
}
