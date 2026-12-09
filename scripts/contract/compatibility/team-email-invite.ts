import assert from "node:assert/strict";
import {
  type Configuration,
  type InviteUsersToTeamOperationRequest,
  ResponseError,
  TeamsApi,
} from "../../../vendor/mattermost/index.js";

export async function checkTeamEmailInvite(
  admin: Configuration,
  outsider: Configuration,
  teamId: string,
  token: string,
  version: string,
) {
  const headers = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  };
  const users = new TeamsApi(admin);
  const goodAddress = "team-invite-receipt@example.test";
  const rejectedAddress = "team-invite-rejected@blocked.example.test";
  const request = {
    teamId,
    graceful: true,
    inviteUsersToTeamRequest: { emails: [goodAddress, rejectedAddress] },
  } satisfies InviteUsersToTeamOperationRequest;

  async function recipients() {
    const response = await fetch("http://smtp:8099/recipients");
    assert.equal(response.status, 200);
    return (await response.json()) as string[];
  }
  async function configure(enabled: boolean, domains: string) {
    const response = await fetch(`${admin.basePath}/api/v4/config/patch`, {
      method: "PUT",
      headers,
      body: JSON.stringify({
        ServiceSettings: { EnableEmailInvitations: enabled },
        TeamSettings: { RestrictCreationToDomains: domains },
      }),
    });
    assert.equal(response.status, 200);
    await response.body?.cancel();
  }
  async function refused(operation: Promise<unknown>, status: number) {
    await assert.rejects(operation, (error: unknown) => {
      if (!(error instanceof ResponseError)) return false;
      void error.response.body?.cancel().catch(() => {});
      return error.response.status === status;
    });
  }

  const config = await fetch(`${admin.basePath}/api/v4/config`, { headers });
  assert.equal(config.status, 200);
  const original = await config.json();
  const enabled = original.ServiceSettings.EnableEmailInvitations;
  const domains = original.TeamSettings.RestrictCreationToDomains;
  assert.equal(typeof enabled, "boolean");
  assert.equal(typeof domains, "string");
  const before = await recipients();
  try {
    await configure(false, "example.test");
    await refused(users.inviteUsersToTeam(request), 501);
    await configure(true, "example.test");
    const missingTeam = "z".repeat(26);
    await refused(
      users.inviteUsersToTeam({ ...request, teamId: missingTeam }),
      404,
    );
    await refused(new TeamsApi(outsider).inviteUsersToTeam(request), 403);
    assert.deepEqual(await recipients(), before);

    const result = await users.inviteUsersToTeamRaw(request);
    assert.equal(result.raw.status, 200);
    const events = await result.value();
    assert.equal(events.length, 2);
    const byAddress = new Map(
      events.map((event) => [event.email, event.error]),
    );
    assert.equal(byAddress.get(goodAddress), null);
    assert.equal(
      byAddress.get(rejectedAddress)?.id,
      "api.team.invite_members.invalid_email.app_error",
    );
    assert.deepEqual(await recipients(), [...before, goodAddress]);
  } finally {
    await configure(enabled, domains);
  }
  console.log(
    `Mattermost ${version} verified signed invitations, partial receipts and one delivery to the SMTP fixture.`,
  );
}
