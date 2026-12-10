import assert from "node:assert/strict";
import { readTeamInviteLink } from "../../../src/mattermost/team-invite-link.ts";
import {
  type Configuration,
  type PatchTeamRequest,
  ResponseError,
  TeamsApi,
} from "../../../vendor/mattermost/index.js";

function permissionRefused(error: unknown) {
  if (!(error instanceof ResponseError)) return false;
  void error.response.body?.cancel().catch(() => {});
  return error.response.status === 403;
}

export async function checkTeamInviteLink(
  admin: Configuration,
  member: Configuration,
  outsider: Configuration,
  teamId: string,
  adminToken: string,
  version: string,
) {
  const teams = new TeamsApi(admin);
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
  const signed = await teams.getTeam({ teamId });
  assert.equal(signed.id, teamId);
  assert.equal(signed.type, "I");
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
  async function checkMemberRead(expectedCode: string) {
    const response = await memberTeams.getTeamRaw({ teamId });
    assert.equal(response.raw.status, 200);
    const wire = (await response.raw.clone().json()) as {
      id: string;
      invite_id?: string;
    };
    const decoded = await response.value();
    assert.equal(wire.id, teamId);
    assert.equal(decoded.id, teamId);
    assert.ok(
      wire.invite_id === expectedCode,
      "The member received an unexpected invite code on the wire",
    );
    assert.ok(
      decoded.inviteId === wire.invite_id,
      "The SDK changed the member's invite code",
    );
  }
  try {
    if (!permissions.includes("invite_user"))
      await setPermissions([...permissions, "invite_user"]);
    await checkMemberRead(team.invite_id);
    const active = new AbortController().signal;
    const link = await readTeamInviteLink(member, teamId, active);
    assert.ok(
      link === `${member.basePath}/signup_user_complete/?id=${team.invite_id}`,
      "The signed account did not return the team invite link",
    );
    await setPermissions(
      permissions.filter((value) => value !== "invite_user"),
    );
    await checkMemberRead("");
    assert.ok(
      (await readTeamInviteLink(member, teamId, active)) === null,
      "The signed account retained a revoked invite link",
    );

    const ordinary = permissions.filter(
      (permission) => !["manage_team", "invite_user"].includes(permission),
    );
    for (const grant of ["invite_user", "manage_team"]) {
      await setPermissions([...ordinary, grant]);
      await assert.rejects(
        memberTeams.regenerateTeamInviteId({ teamId }),
        permissionRefused,
        `A member with only ${grant} could regenerate the invite code`,
      );
    }
    await teams.patchTeam({
      teamId,
      patchTeamRequest: {
        allowOpenInvite: true,
        allowedDomains: "example.test",
      },
    });
    await setPermissions([...ordinary, "manage_team"]);
    for (const patchTeamRequest of [
      { allowOpenInvite: false },
      { allowedDomains: "" },
    ] satisfies PatchTeamRequest[]) {
      await assert.rejects(
        memberTeams.patchTeam({ teamId, patchTeamRequest }),
        permissionRefused,
        "A member without invite_user could save team access",
      );
    }
    await setPermissions([...ordinary, "manage_team", "invite_user"]);
    const before = await memberTeams.getTeam({ teamId });
    assert.equal(before.type, signed.type);
    assert.equal(before.allowOpenInvite, true);
    assert.equal(before.allowedDomains, "example.test");
    assert.ok(
      before.inviteId === team.invite_id,
      "A refused write changed the invite code",
    );
    const savedAccess = await memberTeams.patchTeam({
      teamId,
      patchTeamRequest: { allowOpenInvite: false, allowedDomains: "" },
    });
    const confirmedAccess = await memberTeams.getTeam({ teamId });
    for (const access of [savedAccess, confirmedAccess]) {
      assert.equal(access.id, teamId);
      assert.equal(access.type, signed.type);
      assert.equal(access.allowOpenInvite, false);
      assert.equal(access.allowedDomains, "");
    }
    assert.ok(
      savedAccess.inviteId && savedAccess.inviteId !== before.inviteId,
      "Saving both fields with the required permissions did not rotate the code",
    );
    assert.ok(
      savedAccess.inviteId === confirmedAccess.inviteId,
      "The combined write did not persist the new invite code",
    );
    const updated = await memberTeams.regenerateTeamInviteId({ teamId });
    const confirmed = await memberTeams.getTeam({ teamId });
    assert.equal(updated.id, teamId);
    assert.equal(confirmed.id, teamId);
    assert.ok(
      confirmed.inviteId && confirmed.inviteId !== savedAccess.inviteId,
      "The signed write did not regenerate the invite code",
    );
    assert.ok(
      updated.inviteId === confirmed.inviteId,
      "The rotation response did not contain the new invite code",
    );
  } finally {
    await setPermissions(permissions);
  }

  const current = await teams.getTeam({ teamId });
  assert.equal(current.allowOpenInvite, false);
  async function patchAccess(fields: PatchTeamRequest) {
    const saved = await teams.patchTeam({ teamId, patchTeamRequest: fields });
    const confirmed = await teams.getTeam({ teamId });
    assert.equal(saved.type, signed.type);
    assert.equal(confirmed.type, signed.type);
    return confirmed;
  }
  try {
    const domains = await patchAccess({ allowedDomains: "example.test" });
    assert.equal(domains.allowedDomains, "example.test");
    assert.equal(domains.allowOpenInvite, current.allowOpenInvite);
    assert.ok(
      domains.inviteId === current.inviteId,
      "A domain-only patch changed the invite code",
    );
    const open = await patchAccess({ allowOpenInvite: true });
    assert.equal(open.allowOpenInvite, true);
    assert.equal(open.allowedDomains, domains.allowedDomains);
    assert.ok(
      open.inviteId === domains.inviteId,
      "Opening the team changed the invite code",
    );
    const closed = await patchAccess({ allowOpenInvite: false });
    assert.equal(closed.allowOpenInvite, false);
    assert.equal(closed.allowedDomains, open.allowedDomains);
    assert.ok(
      closed.inviteId && closed.inviteId !== open.inviteId,
      "Closing the team kept the previous invite code",
    );
    const repeated = await patchAccess({ allowOpenInvite: false });
    assert.equal(repeated.allowOpenInvite, false);
    assert.equal(repeated.allowedDomains, closed.allowedDomains);
    assert.ok(
      repeated.inviteId && repeated.inviteId !== closed.inviteId,
      "Resaving closed access kept the previous invite code",
    );
    const cleared = await patchAccess({ allowedDomains: "" });
    assert.equal(cleared.allowedDomains, "");
    assert.equal(cleared.allowOpenInvite, repeated.allowOpenInvite);
    assert.ok(
      cleared.inviteId === repeated.inviteId,
      "Clearing domains changed the invite code",
    );
    console.log(
      `Mattermost ${version} verified domain-only writes preserve invite codes and each explicit false rotates the link without changing the team type.`,
    );
  } finally {
    await patchAccess({ allowedDomains: current.allowedDomains ?? "" });
  }

  const anonymous = await fetch(path);
  assert.equal(anonymous.status, 401);
  await anonymous.body?.cancel();
  await assert.rejects(
    new TeamsApi(outsider).getTeam({ teamId }),
    permissionRefused,
  );
  console.log(
    `Mattermost ${version} verified team invite-code reads and rotation under signed team grants.`,
  );
}
