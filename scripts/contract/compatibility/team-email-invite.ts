import assert from "node:assert/strict";
import {
  inviteTeamEmails,
  inviteTeamGuests,
} from "../../../src/mattermost/team-email-invite.ts";
import {
  AppErrorFromJSON,
  type Configuration,
  ResponseError,
  TeamsApi,
} from "../../../vendor/mattermost/index.js";

export async function checkTeamGuestInvite(
  admin: Configuration,
  teamId: string,
  channelId: string,
  version: string,
) {
  const responses: Response[] = [];
  const api = new TeamsApi(admin).withPostMiddleware(async ({ response }) => {
    responses.push(response);
  });
  const outcome = await inviteTeamGuests(
    api,
    teamId,
    [channelId],
    ["guest-receipt@example.test"],
    new AbortController().signal,
  );
  assert.deepEqual(outcome, { kind: "disabled" });
  assert.equal(responses.length, 1);
  const [response] = responses;
  assert.equal(response.status, 501);
  const body = AppErrorFromJSON(await response.json());
  assert.equal(body.id, "api.team.invite_guests_to_channels.license.error");
  assert.equal(body.statusCode, 501);
  console.log(
    `Mattermost ${version} verified one signed guest invitation returned disabled after a Team Edition license refusal.`,
  );
}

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

  async function observeInvitation(
    emails: string[],
    api = users,
    destination = teamId,
  ) {
    const responses: Response[] = [];
    const observed = api.withPostMiddleware(async ({ response }) => {
      responses.push(response);
    });
    const result = await inviteTeamEmails(
      observed,
      destination,
      emails,
      signal,
    );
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
  async function requireError(response: Response, status: number, id: string) {
    assert.equal(response.status, status);
    const error = AppErrorFromJSON(await response.json());
    assert.equal(error.statusCode, status);
    assert.equal(error.id, id);
    return error;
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
    const disabled = await observeInvitation(addresses);
    assert.deepEqual(disabled.result, { kind: "disabled" });
    await requireError(
      disabled.response,
      501,
      "api.team.invite_members.disabled.app_error",
    );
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
    await requireError(empty, 400, "api.context.invalid_body_param.app_error");
    const { result: missing, response: missingResponse } =
      await observeInvitation(addresses, users, "z".repeat(26));
    assert.equal(missing.kind, "refused");
    assert.equal(missing.refusal.status, 404);
    assert.equal(
      missing.refusal.code,
      "app.team.get_by_invite_id.finding.app_error",
    );
    await requireError(missingResponse, 404, missing.refusal.code);
    const { result: denied, response: deniedResponse } =
      await observeInvitation(addresses, new TeamsApi(outsider));
    assert.equal(denied.kind, "refused");
    assert.equal(denied.refusal.status, 403);
    await requireError(
      deniedResponse,
      403,
      "api.context.permissions.app_error",
    );
    assert.deepEqual(await recipients(), before);

    const rawAddress = "Team-invite-Contract@Example.test";
    const raw = await users.inviteUsersToTeamRaw({
      teamId,
      graceful: true,
      inviteUsersToTeamRequest: { emails: [rawAddress, rejectedAddress] },
    });
    const normalized = rawAddress.toLowerCase();
    assert.deepEqual(await receiptErrors(raw.raw), [
      [normalized, null, undefined],
      [rejectedAddress, "api.team.invite_members.invalid_email.app_error", 400],
    ]);
    assert.deepEqual(await recipients(), [...before, normalized]);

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
    const delivered = [...before, normalized, goodAddress];
    assert.deepEqual(await recipients(), delivered);

    const skippedAddress = "team-invite-token-failure@example.test";
    const skipped = await observeInvitation([skippedAddress]);
    assert.deepEqual(skipped.result, {
      kind: "results",
      results: new Map([[skippedAddress, "accepted"]]),
    });
    assert.deepEqual(await receiptErrors(skipped.response), [
      [skippedAddress, null, undefined],
    ]);
    assert.deepEqual(await recipients(), delivered);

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
    assert.deepEqual(await recipients(), [...delivered, acceptedBySmtp]);

    const reminderFailure = "team-invite-reminder-failure@example.test";
    const reminder = await observeInvitation([reminderFailure]);
    assert.deepEqual(reminder.result, { kind: "unconfirmed" });
    await requireError(reminder.response, 500, "app.job.save.app_error");
    assert.deepEqual(await recipients(), [
      ...delivered,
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
    const rateError = await requireError(
      rateResponse,
      413,
      rateLimit.refusal.code,
    );
    assert.match(rateError.message ?? "", /<no value>.*<no value>/su);
    assert.deepEqual(await recipients(), snapshot);
  } finally {
    await configure(enabled, domains);
  }
  console.log(
    `Mattermost ${version} verified partial invitation receipts, a null error without SMTP handoff, a batch SMTP failure, HTTP 500 after SMTP handoff, and a rate limit before delivery with no retry timing.`,
  );
}
