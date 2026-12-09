import assert from "node:assert/strict";
import { inviteTeamEmails } from "../../../src/mattermost/team-email-invite.ts";
import {
  AppErrorFromJSON,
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
  const signal = new AbortController().signal;
  const enteredAddress = "Team-invite-Receipt@Example.test";
  const goodAddress = enteredAddress.toLowerCase();
  const rejectedAddress = "team-invite-rejected@blocked.example.test";
  const addresses = [enteredAddress, rejectedAddress];

  async function observeInvitation(emails: string[]) {
    const responses: Response[] = [];
    const observed = users.withPostMiddleware(async ({ response }) => {
      responses.push(response);
    });
    const result = await inviteTeamEmails(observed, teamId, emails, signal);
    assert.equal(responses.length, 1);
    return { result, response: responses[0] };
  }
  async function receiptErrors(response: Response) {
    assert.equal(response.status, 200);
    const rows = await response.json();
    assert.ok(Array.isArray(rows));
    return rows.map(({ email, error }) => [
      email,
      error === null ? null : error?.id,
      error?.status_code,
    ]);
  }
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

    const mixed = await observeInvitation(addresses);
    assert.deepEqual(mixed.result, {
      kind: "results",
      results: new Map([
        [goodAddress, "accepted"],
        [rejectedAddress, "refused"],
      ]),
    });
    assert.deepEqual(await receiptErrors(mixed.response), [
      [goodAddress, null, undefined],
      [rejectedAddress, "api.team.invite_members.invalid_email.app_error", 400],
    ]);
    assert.deepEqual(await recipients(), [...before, goodAddress]);

    const skippedAddress = "team-invite-token-failure@example.test";
    const skipped = await observeInvitation([skippedAddress]);
    assert.deepEqual(skipped.result, {
      kind: "results",
      results: new Map([[skippedAddress, "accepted"]]),
    });
    assert.deepEqual(await receiptErrors(skipped.response), [
      [skippedAddress, null, undefined],
    ]);
    assert.deepEqual(await recipients(), [...before, goodAddress]);

    const acceptedBySmtp = "team-invite-smtp-accepted@example.test";
    const refusedBySmtp = "team-invite-smtp-refused@example.test";
    const batch = [acceptedBySmtp, refusedBySmtp];
    const uncertain = await observeInvitation(batch);
    assert.deepEqual(uncertain.result, {
      kind: "results",
      results: new Map(batch.map((email) => [email, "unconfirmed"])),
    });
    assert.deepEqual(
      await receiptErrors(uncertain.response),
      batch.map((email) => [
        email,
        "api.team.invite_members.unable_to_send_email.app_error",
        500,
      ]),
    );
    assert.deepEqual(await recipients(), [
      ...before,
      goodAddress,
      acceptedBySmtp,
    ]);

    const reminderFailure = "team-invite-reminder-failure@example.test";
    const reminder = await observeInvitation([reminderFailure]);
    assert.deepEqual(reminder.result, { kind: "unconfirmed" });
    assert.equal(reminder.response.status, 500);
    const reminderError = AppErrorFromJSON(await reminder.response.json());
    assert.equal(reminderError.statusCode, 500);
    assert.equal(reminderError.id, "app.job.save.app_error");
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
    const { result: rateLimit, response: rateResponse } =
      await observeInvitation(emails);
    assert.equal(rateLimit.kind, "refused");
    assert.equal(rateLimit.refusal.status, 413);
    assert.equal(
      rateLimit.refusal.code,
      "app.email.rate_limit_exceeded.app_error",
    );
    assert.equal(rateResponse.headers.get("Retry-After"), null);
    const rateError = AppErrorFromJSON(await rateResponse.json());
    assert.match(rateError.message ?? "", /<no value>.*<no value>/su);
    assert.deepEqual(await recipients(), snapshot);
  } finally {
    await configure(enabled, domains);
  }
  console.log(
    `Mattermost ${version} verified partial invitation receipts, a null error without SMTP handoff, a batch SMTP failure, HTTP 500 after SMTP handoff, and a rate limit before delivery with no retry timing.`,
  );
}
