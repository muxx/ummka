import assert from "node:assert/strict";
import {
  patchTeamProfile,
  readTeamProfile,
} from "../../../src/mattermost/team-profile.ts";
import {
  Configuration,
  ResponseError,
  TeamsApi,
} from "../../../vendor/mattermost/index.js";

export async function checkTeamProfile(
  admin: Configuration,
  member: Configuration,
  teamId: string,
  foreignTeamId: string,
  adminToken: string,
  version: string,
) {
  const teams = new TeamsApi(admin);
  const memberTeams = new TeamsApi(member);
  const anonymous = new TeamsApi(
    new Configuration({ basePath: admin.basePath }),
  );
  const address = { teamId };
  const initial = await teams.getTeam(address);
  assert.equal(initial.id, teamId);
  assert.equal(initial.name, "team-profile-contract");
  assert.equal(initial.type, "I");
  const initialName = initial.displayName;
  assert.ok(typeof initialName === "string");
  const initialDescription = initial.description;
  assert.ok(
    typeof initialDescription === "string" && initialDescription.trim(),
    "The fixture needs a nonempty description",
  );
  assert.equal(initial.allowOpenInvite, true);
  assert.ok(
    initial.inviteId,
    "The profile fixture needs a visible invitation code",
  );
  const foreignAddress = { teamId: foreignTeamId };
  const foreign = await teams.getTeam(foreignAddress);
  assert.equal(foreign.type, "I");

  const headers = {
    Authorization: `Bearer ${adminToken}`,
    "Content-Type": "application/json",
  };
  const role = await fetch(`${admin.basePath}/api/v4/roles/name/team_user`, {
    headers,
  });
  assert.equal(role.status, 200);
  const { id, permissions } = (await role.json()) as {
    id: string;
    permissions: string[];
  };
  async function setPermissions(value: string[]) {
    const response = await fetch(`${admin.basePath}/api/v4/roles/${id}/patch`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ permissions: value }),
    });
    assert.equal(response.status, 200);
    await response.body?.cancel();
  }
  const status = (expected: number) => (error: unknown) =>
    error instanceof ResponseError && error.response.status === expected;
  const request = (displayName: string) => ({
    ...address,
    patchTeamRequest: { displayName },
  });
  async function checkSavedProfile(displayName: string, description: string) {
    const saved = await memberTeams.getTeam(address);
    assert.equal(saved.id, teamId);
    assert.equal(saved.displayName, displayName);
    assert.equal(saved.description, description);
    return saved;
  }
  const supplementaryLetter = "\u{10400}";
  const displayName = supplementaryLetter.repeat(64);
  const description = "я".repeat(127) + ".";

  try {
    const baseline = permissions.filter((item) => item !== "manage_team");
    await setPermissions(baseline);
    await assert.rejects(
      anonymous.patchTeam(request(displayName)),
      status(401),
    );
    await checkSavedProfile(initialName, initialDescription);
    await assert.rejects(
      memberTeams.patchTeam(request(displayName)),
      status(403),
    );
    await checkSavedProfile(initialName, initialDescription);
    await assert.rejects(
      teams.patchTeam({ ...request(displayName), teamId: "z".repeat(26) }),
      status(404),
    );
    await setPermissions([...baseline, "manage_team"]);
    await assert.rejects(
      memberTeams.patchTeam({ ...request(displayName), ...foreignAddress }),
      status(403),
    );
    assert.equal(
      (await teams.getTeam(foreignAddress)).displayName,
      foreign.displayName,
    );

    const renamed = await memberTeams.patchTeamRaw(request(displayName));
    assert.equal(renamed.raw.status, 200);
    const nameResult = await renamed.value();
    assert.equal(nameResult.displayName, displayName);
    assert.equal(nameResult.description, initialDescription);

    const savedName = await checkSavedProfile(displayName, initialDescription);
    assert.deepEqual(
      [savedName.name, savedName.type, savedName.allowOpenInvite],
      [initial.name, initial.type, initial.allowOpenInvite],
    );
    await assert.rejects(
      teams.patchTeam(request(supplementaryLetter.repeat(65))),
      status(400),
    );
    await checkSavedProfile(displayName, initialDescription);

    const changed = await memberTeams.patchTeam({
      ...address,
      patchTeamRequest: { description },
    });
    assert.equal(changed.displayName, displayName);
    assert.equal(changed.description, description);
    await checkSavedProfile(displayName, description);
    await assert.rejects(
      teams.patchTeam({
        ...address,
        patchTeamRequest: { description: description + "." },
      }),
      status(400),
    );
    await checkSavedProfile(displayName, description);
    const active = new AbortController().signal;
    assert.deepEqual(
      await patchTeamProfile(memberTeams, teamId, { description: "" }, active),
      { kind: "applied", profile: { displayName, description: "" } },
    );
    assert.deepEqual(await readTeamProfile(memberTeams, teamId, active), {
      displayName,
      description: "",
    });
    await setPermissions(baseline);
    await assert.rejects(
      memberTeams.patchTeam(request("Unauthorized name")),
      status(403),
    );

    const after = await teams.getTeam(address);
    assert.equal(after.id, teamId);
    assert.equal(after.displayName, displayName);
    assert.equal(after.description, "");
    assert.deepEqual(
      [after.name, after.type, after.allowOpenInvite],
      [initial.name, initial.type, initial.allowOpenInvite],
    );
    assert.ok(
      after.inviteId === initial.inviteId,
      "A profile write changed the invitation code",
    );
  } finally {
    await setPermissions(permissions);
    await teams.patchTeam({
      ...address,
      patchTeamRequest: {
        displayName: initialName,
        description: initialDescription,
      },
    });
  }
  console.log(
    `Mattermost ${version} verified partial team profile writes, Unicode limits, and scoped management access.`,
  );
}
