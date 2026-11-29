import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readPrivateConversationRoster } from "../../../src/mattermost/private-conversation-roster.ts";
import { openRecipientConversation } from "../../../src/mattermost/recipient-conversation.ts";
import {
  Configuration,
  ResponseError,
} from "../../../vendor/mattermost/index.js";

type Create = (
  route: string,
  body: object,
  token?: string,
) => Promise<Response>;

export async function checkPrivateRoster(
  base: string,
  create: Create,
  adminToken: string,
  owner: { id: string; token: string },
  otherId: string,
  outsider: { id: string; token: string },
  teamId: string,
  version: string,
) {
  const config = new Configuration({
    basePath: base,
    accessToken: owner.token,
  });
  const read = (id: string) =>
    readPrivateConversationRoster(config, owner.id, id);
  const disposable = await (
    await create("users", {
      username: "roster-participant",
      email: "roster-participant@example.test",
      password: randomBytes(24).toString("hex") + "aA7!",
    })
  ).json();
  await create(
    `teams/${teamId}/members`,
    { team_id: teamId, user_id: disposable.id },
    adminToken,
  );
  const direct = await (
    await create("channels/direct", [owner.id, disposable.id], owner.token)
  ).json();
  const self = await (
    await create("channels/direct", [owner.id], owner.token)
  ).json();
  const group = await (
    await create(
      "channels/group",
      [owner.id, otherId, disposable.id],
      owner.token,
    )
  ).json();
  assert.deepEqual(await read(self.id), { kind: "D", profiles: [] });
  assert.deepEqual(
    (await read(direct.id)).profiles.map((p) => p.id),
    [disposable.id],
  );
  let roster = await read(group.id);
  assert.equal(roster.kind, "G");
  assert.deepEqual(
    roster.profiles.map((p) => p.id).sort(),
    [otherId, disposable.id].sort(),
  );
  const otherConnection = new Configuration({
    basePath: base,
    accessToken: outsider.token,
  });
  const otherRoster = (id: string) =>
    readPrivateConversationRoster(otherConnection, outsider.id, id);
  const denied = (error: unknown) =>
    error instanceof ResponseError && error.response.status === 403;
  await assert.rejects(otherRoster(group.id), denied);
  const changed = await openRecipientConversation(config, owner.id, [
    otherId,
    disposable.id,
    outsider.id,
  ]);
  assert.equal(changed.kind, "applied");
  assert.equal(changed.channelKind, "G");
  assert.notEqual(changed.channelId, group.id);
  assert.deepEqual(
    new Set(
      (await otherRoster(changed.channelId)).profiles.map(({ id }) => id),
    ),
    new Set([owner.id, otherId, disposable.id]),
  );
  assert.deepEqual(
    new Set((await read(group.id)).profiles.map(({ id }) => id)),
    new Set([otherId, disposable.id]),
  );
  await assert.rejects(otherRoster(group.id), denied);
  const adminHeaders = {
    Authorization: `Bearer ${adminToken}`,
    "Content-Type": "application/json",
  };
  const endpoint = `${base}/api/v4/users/${disposable.id}`;
  assert.equal(
    (await fetch(endpoint, { method: "DELETE", headers: adminHeaders })).status,
    200,
  );
  roster = await read(group.id);
  assert.ok(
    (roster.profiles.find((p) => p.id === disposable.id)?.deleteAt ?? 0) > 0,
  );
  const settings = await fetch(`${base}/api/v4/config`, {
    headers: adminHeaders,
  });
  assert.equal(settings.status, 200);
  const original = (await settings.json()).ServiceSettings
    .EnableAPIUserDeletion;
  assert.equal(typeof original, "boolean");
  async function setFixtureDeletion(enabled: boolean) {
    const result = await fetch(`${base}/api/v4/config/patch`, {
      method: "PUT",
      headers: adminHeaders,
      body: JSON.stringify({
        ServiceSettings: { EnableAPIUserDeletion: enabled },
      }),
    });
    assert.equal(result.status, 200);
  }
  try {
    await setFixtureDeletion(true);
    assert.equal(
      (
        await fetch(endpoint + "?permanent=true", {
          method: "DELETE",
          headers: adminHeaders,
        })
      ).status,
      200,
    );
    roster = await read(group.id);
    assert.equal(roster.kind, "G");
    assert.deepEqual(
      roster.profiles.map((p) => p.id),
      [otherId],
    );
  } finally {
    await setFixtureDeletion(original);
  }
  console.log(
    `Mattermost ${version} verified the current private conversation roster through deactivation and permanent removal, and both signed participants verified the different group without changing its source.`,
  );
}
