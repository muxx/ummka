import assert from "node:assert/strict";
import {
  addTeamMembers,
  searchTeamMemberCandidates,
} from "../../../src/mattermost/team-member-addition.ts";
import { readTeamMemberState } from "../../../src/mattermost/team-membership-write.ts";
import {
  type Configuration,
  ResponseError,
  TeamsApi,
  UsersApi,
} from "../../../vendor/mattermost/index.js";

function forbidden(error: unknown) {
  if (!(error instanceof ResponseError)) return false;
  void error.response.body?.cancel().catch(() => {});
  return error.response.status === 403;
}

export async function checkTeamMemberAddition(
  admin: Configuration,
  outsider: { config: Configuration; userId: string },
  teamId: string,
  candidate: { id: string; username: string },
  adminId: string,
  version: string,
) {
  const teams = new TeamsApi(admin);
  const users = new UsersApi(admin);
  const target = { teamId, userId: candidate.id };
  const missing = { teamId, userId: "z".repeat(26) };
  const query = {
    term: candidate.username,
    notInTeamId: teamId,
    groupConstrained: false,
    allowInactive: false,
  };
  const team = await teams.getTeam({ teamId });
  assert.equal(team.policyEnforced, version === "10.10.1" ? undefined : false);
  assert.equal(team.allowOpenInvite, false);
  if (version === "12.1.0") {
    const candidatesWithoutPolicy = await users.getUsers({
      notInTeam: teamId,
      abacMatchOnly: true,
      term: `no-match-${candidate.id}`,
      perPage: 100,
    });
    assert.ok(candidatesWithoutPolicy.some(({ id }) => id === candidate.id));
    await assert.rejects(
      new UsersApi(outsider.config).getUsers({
        notInTeam: teamId,
        abacMatchOnly: true,
        term: candidate.username,
        perPage: 20,
      }),
      forbidden,
    );
  }
  assert.deepEqual(await readTeamMemberState(teams, target), {
    kind: "absent",
  });
  assert.ok(
    (await users.searchUsers({ searchUsersRequest: query })).some(
      ({ id }) => id === target.userId,
    ),
  );

  const single = {
    teamId,
    graceful: true as const,
    addTeamMemberRequest: [target],
  };
  await assert.rejects(
    new TeamsApi(outsider.config).addTeamMembers(single),
    forbidden,
  );

  const reply = await teams.addTeamMembersRaw({
    ...single,
    addTeamMemberRequest: [target, missing],
  });
  assert.equal(reply.raw.status, 201);
  const results = await reply.value();
  assert.deepEqual(
    results.map(({ userId }) => userId).sort(),
    [target.userId, missing.userId].sort(),
  );
  const added = results.find(({ userId }) => userId === target.userId);
  assert.equal(added?.error, null);
  assert.equal(added.member?.teamId, teamId);
  assert.equal(added.member.userId, target.userId);
  const failed = results.find(({ userId }) => userId === missing.userId);
  assert.equal(failed?.member, null);
  assert.ok(failed.error?.id);
  try {
    assert.deepEqual(await readTeamMemberState(teams, target), {
      kind: "member",
      admin: false,
      guest: false,
    });
    assert.ok(
      !(await users.searchUsers({ searchUsersRequest: query })).some(
        ({ id }) => id === target.userId,
      ),
    );
  } finally {
    await teams.removeTeamMember(target);
  }
  const active = new AbortController().signal;
  const denied = await addTeamMembers(
    new TeamsApi(outsider.config),
    outsider.userId,
    teamId,
    [target.userId],
    active,
  );
  assert.equal(denied.kind, "refused");
  assert.equal(denied.refusal.status, 403);
  assert.deepEqual(await readTeamMemberState(teams, target), {
    kind: "absent",
  });
  const candidates = await searchTeamMemberCandidates(
    admin,
    adminId,
    teamId,
    candidate.username,
    active,
  );
  assert.ok(candidates.some(({ id }) => id === target.userId));
  const signed = await addTeamMembers(
    teams,
    adminId,
    teamId,
    [target.userId, missing.userId],
    active,
  );
  assert.equal(signed.kind, "results");
  try {
    assert.deepEqual(signed.results.get(target.userId), { kind: "added" });
    assert.equal(signed.results.get(missing.userId)?.kind, "refused");
    assert.ok(
      !(
        await searchTeamMemberCandidates(
          admin,
          adminId,
          teamId,
          candidate.username,
          active,
        )
      ).some(({ id }) => id === target.userId),
    );
  } finally {
    await teams.removeTeamMember(target);
  }
  console.log(
    `Mattermost ${version} verified team candidate search, signed refusal, and mixed team-member addition results.`,
  );
}
