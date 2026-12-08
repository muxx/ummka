import assert from "node:assert/strict";
import {
  type Configuration,
  ResponseError,
  TeamsApi,
  type UpdateTeamMemberSchemeRolesOperationRequest,
} from "../../../vendor/mattermost/index.js";

export async function checkTeamMemberRoles(
  admin: Configuration,
  member: Configuration,
  teamId: string,
  userId: string,
  adminToken: string,
  adminId: string,
  outsideId: string,
  version: string,
) {
  const teams = new TeamsApi(admin);
  const ordinary = new TeamsApi(member);
  const address = { teamId, userId };
  const joined = await teams.addTeamMember({
    teamId,
    addTeamMemberRequest: address,
  });
  assert.equal(joined.userId, userId);
  assert.equal(joined.teamId, teamId);
  assert.equal(joined.schemeAdmin, false);
  assert.equal(joined.schemeUser, true);

  const explicitRole = "fixture_channel_member";
  const setRole = await fetch(
    `${admin.basePath}/api/v4/teams/${teamId}/members/${userId}/roles`,
    {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ roles: `team_user ${explicitRole}` }),
    },
  );
  assert.equal(setRole.status, 200);
  const initial = await teams.getTeamMember(address);
  assert.equal(initial.explicitRoles, explicitRole);
  const adminAddress = { teamId, userId: adminId };
  const fullAdmin = await teams.getTeamMember(adminAddress);
  assert.equal(fullAdmin.schemeAdmin, true);
  const visibleAdmin = await ordinary.getTeamMember(adminAddress);
  assert.deepEqual(
    visibleAdmin,
    version === "10.10.1"
      ? fullAdmin
      : {
          teamId,
          userId: adminId,
          roles: "",
          explicitRoles: "",
          deleteAt: -1,
          schemeAdmin: false,
          schemeUser: false,
          schemeGuest: false,
        },
  );
  const emptyRequest = await fetch(
    `${admin.basePath}/api/v4/teams/${teamId}/members/ids`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: "[]",
    },
  );
  assert.equal(emptyRequest.status, 400);
  await emptyRequest.body?.cancel();
  const directory = await ordinary.getTeamMembersByIds({
    teamId,
    requestBody: [adminId, outsideId, userId],
  });
  assert.equal(directory.length, 2);
  assert.deepEqual(
    directory.find((row) => row.userId === adminId),
    visibleAdmin,
  );
  assert.deepEqual(
    directory.find((row) => row.userId === userId),
    initial,
  );
  assert.deepEqual(
    await ordinary.getTeamMembersByIds({ teamId, requestBody: [outsideId] }),
    [],
  );
  const target = (
    admin: boolean,
  ): UpdateTeamMemberSchemeRolesOperationRequest => ({
    ...address,
    updateTeamMemberSchemeRolesRequest: {
      schemeUser: true,
      ...(admin ? {} : { schemeGuest: false as const }),
      schemeAdmin: admin,
    },
  });

  await assert.rejects(
    ordinary.updateTeamMemberSchemeRoles(target(true)),
    (error) => error instanceof ResponseError && error.response.status === 403,
  );
  assert.deepEqual(await teams.getTeamMember(address), initial);
  for (const rejectedFlags of [
    { scheme_user: false },
    { scheme_guest: true },
  ]) {
    const reply = await fetch(
      `${admin.basePath}/api/v4/teams/${teamId}/members/${userId}/schemeRoles`,
      {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${adminToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          scheme_user: true,
          scheme_admin: true,
          ...rejectedFlags,
        }),
      },
    );
    assert.equal(reply.status, 400, JSON.stringify(rejectedFlags));
    await reply.body?.cancel();
    assert.deepEqual(await teams.getTeamMember(address), initial);
  }
  for (const adminFlag of [true, false]) {
    const reply = await teams.updateTeamMemberSchemeRolesRaw(target(adminFlag));
    assert.equal(reply.raw.status, 200);
    assert.equal((await reply.value()).status, "OK");
    const fresh = await teams.getTeamMember(address);
    assert.equal(fresh.schemeAdmin, adminFlag);
    assert.equal(fresh.schemeUser, true);
    assert.equal(fresh.schemeGuest, initial.schemeGuest);
    assert.equal(fresh.explicitRoles, explicitRole);
    assert.deepEqual(
      await ordinary.getTeamMembersByIds({ teamId, requestBody: [userId] }),
      [fresh],
    );
  }
  console.log(
    `Mattermost ${version} verified exact and batch team membership reads, permitted promotion and demotion, and denial without a role change.`,
  );
}
