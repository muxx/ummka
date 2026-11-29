import assert from "node:assert/strict";
import { accountSyncedDrafts } from "../../../src/mattermost/account-synced-drafts.ts";
import {
  Configuration,
  PreferencesApi,
  ResponseError,
} from "../../../vendor/mattermost/index.js";

type Login = { id: string; token: string };

export async function checkAccountSyncedDrafts(
  basePath: string,
  version: string,
  owner: Login,
  peer: Login,
  target: {
    teamId: string;
    inaccessibleTeamId: string;
    otherTeamId: string;
    channelId: string;
    rootId: string;
    dmId: string;
    groupId: string;
    fileId: string;
  },
  configure: (allow: boolean) => Promise<void>,
) {
  const {
    teamId,
    inaccessibleTeamId,
    otherTeamId,
    channelId,
    rootId,
    dmId,
    groupId,
    fileId,
  } = target;
  function open({ id, token }: Login) {
    const requests: string[] = [];
    const config = new Configuration({
      basePath,
      accessToken: token,
      fetchApi: async (input, init) => {
        const request = new Request(input, init);
        requests.push(`${request.method} ${new URL(request.url).pathname}`);
        assert.equal(request.headers.get("Authorization"), `Bearer ${token}`);
        return fetch(request);
      },
    });
    const methods = accountSyncedDrafts(
      config,
      id,
      (read, signal) => read(signal ?? new AbortController().signal),
      async () => null,
    );
    return { ...methods, requests };
  }
  async function optOut({ id, token }: Login, off: boolean) {
    const api = new PreferencesApi(
      new Configuration({ basePath, accessToken: token }),
    );
    assert.equal(
      (
        await api.updatePreferences({
          userId: "me",
          preference: [
            {
              userId: id,
              category: "advanced_settings",
              name: "sync_drafts",
              value: off ? "false" : "true",
            },
          ],
        })
      ).status,
      "OK",
    );
  }

  const writer = open(owner);
  const reader = open(owner);
  const other = open(peer);
  const channel = { channelId };
  const thread = { channelId, rootId };

  await optOut(peer, true);
  async function expectDisabled(
    account: typeof writer,
    scope: "installation" | "user",
  ) {
    account.requests.length = 0;
    const expected = { kind: "disabled", scope };
    assert.deepEqual(await account.readSyncedDrafts(teamId), expected);
    assert.deepEqual(
      await account.upsertSyncedDraft(thread, { message: "blocked" }),
      expected,
    );
    assert.deepEqual(await account.deleteSyncedDraft(channel), expected);
    const perAction = [
      "GET /api/v4/config/client",
      ...(scope === "user" ? ["GET /api/v4/users/me/preferences"] : []),
    ];
    assert.deepEqual(account.requests, [
      ...perAction,
      ...perAction,
      ...perAction,
    ]);
  }
  await expectDisabled(other, "user");
  // A missing preference defaults to sync on for the current account only.
  assert.deepEqual(await reader.readSyncedDrafts(teamId), {
    kind: "available",
    teamId,
    drafts: [],
  });

  const createAt = Date.UTC(2020, 5, 1);
  const priority = {
    priority: "important",
    requestedAck: true,
    persistentNotifications: false,
  } as const;
  const channelWrite = await writer.upsertSyncedDraft(channel, {
    message: "Account channel draft",
    createAt,
    fileIds: [fileId],
    priority,
    props: { origin: "account-draft-fixture" },
    type: "fixture_draft",
  });
  assert.ok(channelWrite.kind === "saved");
  assert.equal(channelWrite.draft.userId, owner.id);
  assert.equal(channelWrite.draft.rootId, null);
  assert.equal(channelWrite.draft.createAt, createAt);
  assert.ok(channelWrite.draft.updateAt > createAt);
  assert.equal(
    channelWrite.draft.metadata?.files?.[0]?.name,
    "draft-proof.txt",
  );
  assert.deepEqual(channelWrite.draft.fileIds, [fileId]);
  assert.deepEqual(channelWrite.draft.priority, priority);
  assert.equal(
    channelWrite.draft.type,
    version === "12.1.0" ? "fixture_draft" : undefined,
  );

  const reply = await writer.upsertSyncedDraft(thread, {
    message: "Account reply draft",
  });
  assert.ok(reply.kind === "saved");
  assert.equal(reply.draft.rootId, rootId);
  const personal = await writer.upsertSyncedDraft(
    { channelId: dmId },
    { message: "Account direct draft" },
  );
  assert.ok(personal.kind === "saved");
  const group = await writer.upsertSyncedDraft(
    { channelId: groupId },
    { message: "Account group draft" },
  );
  assert.ok(group.kind === "saved");
  const listed = await reader.readSyncedDrafts(teamId);
  assert.ok(listed.kind === "available");
  assert.deepEqual(
    listed.drafts
      .map(({ channelId, rootId, message }) =>
        JSON.stringify([channelId, rootId, message]),
      )
      .sort(),
    [
      [channelId, null, "Account channel draft"],
      [channelId, rootId, "Account reply draft"],
      [dmId, null, "Account direct draft"],
      [groupId, null, "Account group draft"],
    ]
      .map((row) => JSON.stringify(row))
      .sort(),
  );
  assert.deepEqual(
    listed.drafts.find(
      (draft) => draft.channelId === channelId && draft.rootId === null,
    ),
    channelWrite.draft,
  );

  const otherTeam = await reader.readSyncedDrafts(otherTeamId);
  assert.ok(otherTeam.kind === "available");
  assert.deepEqual(
    otherTeam.drafts.map((draft) => draft.channelId).sort(),
    [dmId, groupId].sort(),
  );

  await optOut(peer, false);
  const peerDrafts = await other.readSyncedDrafts(teamId);
  assert.ok(peerDrafts.kind === "available");
  assert.deepEqual(
    peerDrafts.drafts.map((draft) => draft.userId),
    [peer.id],
  );
  await assert.rejects(
    reader.readSyncedDrafts(inaccessibleTeamId),
    (error: unknown) =>
      error instanceof ResponseError && error.response.status === 403,
  );
  assert.deepEqual(await reader.readListForStorage(inaccessibleTeamId), {
    kind: "forbidden",
  });

  const edit = await writer.upsertSyncedDraft(thread, {
    message: "Edited account reply",
    createAt: reply.draft.createAt,
  });
  assert.ok(edit.kind === "saved");
  assert.equal(edit.draft.rootId, rootId);
  assert.equal(edit.draft.createAt, reply.draft.createAt);
  assert.equal(edit.draft.message, "Edited account reply");
  const edited = await reader.readSyncedDrafts(teamId);
  assert.ok(edited.kind === "available");
  assert.deepEqual(
    edited.drafts.find((draft) => draft.rootId === rootId),
    edit.draft,
  );
  assert.deepEqual(await writer.deleteSyncedDraft(thread), { kind: "deleted" });
  const afterDelete = await reader.readSyncedDrafts(teamId);
  assert.ok(afterDelete.kind === "available");
  assert.deepEqual(
    afterDelete.drafts.map((draft) => draft.channelId).sort(),
    [channelId, dmId, groupId].sort(),
  );

  assert.deepEqual(
    await writer.upsertSyncedDraft(channel, { message: "", fileIds: [fileId] }),
    { kind: "absent" },
  );
  const afterEmpty = await reader.readSyncedDrafts(teamId);
  assert.ok(afterEmpty.kind === "available");
  assert.deepEqual(
    afterEmpty.drafts.map((draft) => draft.channelId).sort(),
    [dmId, groupId].sort(),
  );
  assert.deepEqual(await writer.deleteSyncedDraft({ channelId: dmId }), {
    kind: "deleted",
  });
  assert.deepEqual(await writer.deleteSyncedDraft({ channelId: groupId }), {
    kind: "deleted",
  });
  assert.deepEqual(await reader.readSyncedDrafts(teamId), {
    kind: "available",
    teamId,
    drafts: [],
  });

  await configure(false);
  try {
    await expectDisabled(writer, "installation");
  } finally {
    await configure(true);
  }
  assert.deepEqual(await reader.readSyncedDrafts(teamId), {
    kind: "available",
    teamId,
    drafts: [],
  });
  console.log(
    `Mattermost ${version} verified signed account drafts, team-independent D/G, explicit mutations between independent connections, zero draft traffic during both opt-outs, fresh settings, exact thread deletion, file-only absence and 403.`,
  );
}
