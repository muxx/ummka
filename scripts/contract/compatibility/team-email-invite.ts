import assert from "node:assert/strict";
import { inviteTeamEmails } from "../../../src/mattermost/team-email-invite.ts";
import {
  type Configuration,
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
  const enteredAddress = "Team-invite-Receipt@Example.test";
  const goodAddress = enteredAddress.toLowerCase();
  const rejectedAddress = "team-invite-rejected@blocked.example.test";
  const addresses = [enteredAddress, rejectedAddress];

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
  const config = await fetch(`${admin.basePath}/api/v4/config`, { headers });
  assert.equal(config.status, 200);
  const original = await config.json();
  const enabled = original.ServiceSettings.EnableEmailInvitations;
  const domains = original.TeamSettings.RestrictCreationToDomains;
  assert.equal(typeof enabled, "boolean");
  assert.equal(typeof domains, "string");
  const before = await recipients();
  try {
    const signal = new AbortController().signal;
    await configure(false, "example.test");
    assert.deepEqual(await inviteTeamEmails(users, teamId, addresses, signal), {
      kind: "disabled",
    });
    await configure(true, "example.test");
    const empty = await users
      .inviteUsersToTeam({
        teamId,
        graceful: true,
        inviteUsersToTeamRequest: { emails: [] },
      })
      .catch((error: unknown) => {
        assert.ok(error instanceof ResponseError);
        return error.response;
      });
    assert.ok(empty instanceof Response);
    assert.equal(empty.status, 400);
    assert.equal(
      (await empty.json()).id,
      "api.context.invalid_body_param.app_error",
    );
    const missing = await inviteTeamEmails(
      users,
      "z".repeat(26),
      addresses,
      signal,
    );
    assert.equal(missing.kind, "refused");
    assert.equal(missing.refusal.status, 404);
    assert.equal(
      missing.refusal.code,
      "app.team.get_by_invite_id.finding.app_error",
    );
    const denied = await inviteTeamEmails(
      new TeamsApi(outsider),
      teamId,
      addresses,
      signal,
    );
    assert.equal(denied.kind, "refused");
    assert.equal(denied.refusal.status, 403);
    assert.deepEqual(await recipients(), before);

    const result = await inviteTeamEmails(users, teamId, addresses, signal);
    assert.deepEqual(result, {
      kind: "results",
      results: new Map([
        [goodAddress, "sent"],
        [rejectedAddress, "refused"],
      ]),
    });
    assert.deepEqual(await recipients(), [...before, goodAddress]);

    const skippedAddress = "team-invite-token-failure@example.test";
    const skipped = await users.inviteUsersToTeamRaw({
      ...request,
      inviteUsersToTeamRequest: { emails: [skippedAddress] },
    });
    assert.equal(skipped.raw.status, 200);
    assert.deepEqual(await skipped.value(), [
      { email: skippedAddress, error: null },
    ]);
    assert.deepEqual(await recipients(), [...before, goodAddress]);

    const acceptedBySmtp = "team-invite-smtp-accepted@example.test";
    const refusedBySmtp = "team-invite-smtp-refused@example.test";
    const partial = await users.inviteUsersToTeamRaw({
      ...request,
      inviteUsersToTeamRequest: { emails: [acceptedBySmtp, refusedBySmtp] },
    });
    assert.equal(partial.raw.status, 200);
    const uncertain = await partial.value();
    assert.deepEqual(
      uncertain.map(({ email, error }) => [
        email,
        error?.id,
        error?.statusCode,
      ]),
      [
        [
          acceptedBySmtp,
          "api.team.invite_members.unable_to_send_email.app_error",
          500,
        ],
        [
          refusedBySmtp,
          "api.team.invite_members.unable_to_send_email.app_error",
          500,
        ],
      ],
    );
    assert.deepEqual(await recipients(), [
      ...before,
      goodAddress,
      acceptedBySmtp,
    ]);

    const reminderFailure = "team-invite-reminder-failure@example.test";
    assert.deepEqual(
      await inviteTeamEmails(users, teamId, [reminderFailure], signal),
      { kind: "unconfirmed" },
    );
    assert.deepEqual(await recipients(), [
      ...before,
      goodAddress,
      acceptedBySmtp,
      reminderFailure,
    ]);

    const snapshot = await recipients();
    const emails = Array.from(
      { length: 21 },
      (_, index) => `team-invite-rate-${index}@example.test`,
    );
    const rateLimit = await requireError(
      users.inviteUsersToTeam({
        ...request,
        inviteUsersToTeamRequest: { emails },
      }),
      413,
      "app.email.rate_limit_exceeded.app_error",
    );
    assert.equal(rateLimit.headers.get("Retry-After"), null);
    assert.match(rateLimit.message, /<no value>.*<no value>/su);
    assert.deepEqual(await recipients(), snapshot);
  } finally {
    await configure(enabled, domains);
  }
  console.log(
    `Mattermost ${version} verified partial invitation receipts, a null error without SMTP handoff, a batch SMTP failure, HTTP 500 after SMTP handoff, and a rate limit before delivery with no retry timing.`,
  );
}
