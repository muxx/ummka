import assert from "node:assert/strict";
import {
  type Configuration,
  ResponseError,
  TeamsApi,
} from "../../../vendor/mattermost/index.js";

export async function checkTeamInviteLink(
  admin: Configuration,
  member: Configuration,
  outsider: Configuration,
  teamId: string,
  adminToken: string,
  version: string,
) {
  const memberTeams = new TeamsApi(member);
  const headers = {
    Authorization: `Bearer ${adminToken}`,
    "Content-Type": "application/json",
  };
  const path = `${admin.basePath}/api/v4/teams/${teamId}`;
  const raw = await fetch(path, { headers });
  assert.equal(raw.status, 200);
  const team = (await raw.json()) as { id: string; invite_id?: string };
  assert.equal(team.id, teamId);
  assert.ok(team.invite_id, "The administrator has no team invite code");
  const signed = await new TeamsApi(admin).getTeam({ teamId });
  assert.equal(signed.id, teamId);
  assert.ok(
    signed.inviteId === team.invite_id,
    "The SDK changed the invite code",
  );

  const role = await fetch(`${admin.basePath}/api/v4/roles/name/team_user`, {
    headers,
  });
  assert.equal(role.status, 200);
  const { id, permissions } = (await role.json()) as {
    id: string;
    permissions: string[];
  };
  async function setPermissions(next: string[]) {
    const changed = await fetch(`${admin.basePath}/api/v4/roles/${id}/patch`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ permissions: next }),
    });
    assert.equal(changed.status, 200);
    await changed.body?.cancel();
  }
  try {
    if (!permissions.includes("invite_user"))
      await setPermissions([...permissions, "invite_user"]);
    const available = await memberTeams.getTeam({ teamId });
    assert.ok(
      available.inviteId === team.invite_id,
      "The granted member has no invite code",
    );
    await setPermissions(
      permissions.filter((value) => value !== "invite_user"),
    );
    const redacted = await memberTeams.getTeam({ teamId });
    assert.equal(redacted.id, teamId);
    assert.ok(!redacted.inviteId, "The revoked member received an invite code");
  } finally {
    await setPermissions(permissions);
  }

  const anonymous = await fetch(path);
  assert.equal(anonymous.status, 401);
  await anonymous.body?.cancel();
  await assert.rejects(new TeamsApi(outsider).getTeam({ teamId }), (error) => {
    if (!(error instanceof ResponseError)) return false;
    void error.response.body?.cancel().catch(() => {});
    return error.response.status === 403;
  });
  console.log(
    `Mattermost ${version} verified exact team reads and invite code visibility under signed team grants.`,
  );
}
