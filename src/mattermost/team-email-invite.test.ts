import { expect, test, vi } from "vitest";
import { Configuration, TeamsApi } from "../../vendor/mattermost/index.js";
import { inviteTeamEmails, inviteTeamGuests } from "./team-email-invite.ts";

const teamId = "t".repeat(26);
const good = "anna@example.test";
const rejected = "mark@blocked.example.test";
const addresses = [good, rejected];

function account(body: unknown, status = 200) {
  const fetchApi = vi
    .fn<typeof fetch>()
    .mockImplementation(async () => Response.json(body, { status }));
  return {
    fetchApi,
    api: new TeamsApi(
      new Configuration({
        basePath: "https://workspace.example.test/chat",
        accessToken: "fixture-account",
        fetchApi,
      }),
    ),
    signal: new AbortController().signal,
  };
}

test.each([
  "api.team.invite_members.invalid_email.app_error",
  "api.team.invite_members.account_deactivated.app_error",
])(
  "correlates mixed invitation receipts by address through one signed request (%s)",
  async (id) => {
    const { api, fetchApi, signal } = account([
      { email: rejected, error: { id, status_code: 400 } },
      { email: good, error: null },
    ]);
    await expect(
      inviteTeamEmails(api, teamId, ["  ANNA@example.test ", rejected], signal),
    ).resolves.toEqual({
      kind: "results",
      results: new Map([
        [good, "accepted"],
        [rejected, "refused"],
      ]),
    });
    expect(fetchApi).toHaveBeenCalledExactlyOnceWith(
      `https://workspace.example.test/chat/api/v4/teams/${teamId}/invite/email?graceful=true`,
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ emails: addresses }),
        headers: expect.objectContaining({
          Authorization: "Bearer fixture-account",
        }),
        signal,
      }),
    );
  },
);

test("keeps an omitted receipt error unconfirmed without retrying the batch", async () => {
  const { api, fetchApi, signal } = account([
    { email: good, error: null },
    { email: rejected },
  ]);
  await expect(
    inviteTeamEmails(api, teamId, addresses, signal),
  ).resolves.toEqual({
    kind: "results",
    results: new Map([
      [good, "accepted"],
      [rejected, "unconfirmed"],
    ]),
  });
  expect(fetchApi).toHaveBeenCalledOnce();
});

test.each([undefined, 500])(
  "keeps a refusal receipt unconfirmed with AppError status %s",
  async (statusCode) => {
    const { api, fetchApi, signal } = account([
      {
        email: rejected,
        error: {
          id: "api.team.invite_members.invalid_email.app_error",
          status_code: statusCode,
        },
      },
    ]);
    await expect(
      inviteTeamEmails(api, teamId, [rejected], signal),
    ).resolves.toEqual({
      kind: "results",
      results: new Map([[rejected, "unconfirmed"]]),
    });
    expect(fetchApi).toHaveBeenCalledOnce();
  },
);

test.each([
  "api.team.invite_members.unable_to_send_email.app_error",
  "api.team.invite_members.unable_to_send_email_with_defaults.app_error",
])(
  "keeps both addresses unconfirmed after a batch SMTP failure (%s)",
  async (code) => {
    const { api, fetchApi, signal } = account(
      addresses.map((email) => ({
        email,
        error: { id: code, status_code: 500 },
      })),
    );
    await expect(
      inviteTeamEmails(api, teamId, addresses, signal),
    ).resolves.toEqual({
      kind: "results",
      results: new Map(addresses.map((email) => [email, "unconfirmed"])),
    });
    expect(fetchApi).toHaveBeenCalledOnce();
  },
);

test.each([
  [{ email: good, error: null }],
  [
    { email: good, error: null },
    { email: good, error: null },
  ],
  [
    { email: good, error: null },
    { email: "elsewhere@example.test", error: null },
  ],
])("keeps inconsistent receipts unconfirmed (%j)", async (...rows) => {
  const { api, fetchApi, signal } = account(rows);
  await expect(
    inviteTeamEmails(api, teamId, addresses, signal),
  ).resolves.toEqual({ kind: "unconfirmed" });
  expect(fetchApi).toHaveBeenCalledOnce();
});

test("keeps an unexpected success status unconfirmed before middleware reads the body", async () => {
  const { api, fetchApi, signal } = account(
    [{ email: good, error: null }],
    201,
  );
  const capture = vi.fn<(response: Response) => void>();
  const observed = api.withPostMiddleware(async ({ response }) => {
    capture(response);
  });
  const settled = vi.fn();
  const invitation = inviteTeamEmails(observed, teamId, [good], signal).then(
    settled,
  );
  await vi.waitFor(() => expect(capture).toHaveBeenCalledOnce());
  try {
    await vi.waitFor(
      () => expect(settled).toHaveBeenCalledWith({ kind: "unconfirmed" }),
      { timeout: 1000 },
    );
  } finally {
    await capture.mock.calls[0][0].text();
    await invitation;
  }
  expect(fetchApi).toHaveBeenCalledOnce();
});

test.each([
  [501, "api.team.invite_members.disabled.app_error", "disabled"],
  [500, "app.job.save.app_error", "unconfirmed"],
  [400, "app.job.save.app_error", "unconfirmed"],
  [401, "api.context.session_expired.app_error", "unauthorized"],
  [403, "api.context.permissions.app_error", "refused"],
  [404, "app.team.get_by_invite_id.finding.app_error", "refused"],
  [404, "api.context.404.app_error", "unconfirmed"],
  [413, "app.email.rate_limit_exceeded.app_error", "refused"],
  [413, "app.job.save.app_error", "unconfirmed"],
  [500, "app.team.get_by_invite_id.finding.app_error", "unconfirmed"],
])(
  "distinguishes confirmed refusal from an uncertain send (%s, %s)",
  async (status, id, expected) => {
    const { api, fetchApi, signal } = account(
      { id, status_code: status },
      status,
    );
    await expect(
      inviteTeamEmails(api, teamId, addresses, signal),
    ).resolves.toMatchObject({ kind: expected });
    expect(fetchApi).toHaveBeenCalledOnce();
  },
);

test.each(["alice,bob@example.test", "alice@first,second.test"])(
  "rejects a batch with a comma in an address before dispatch (%s)",
  async (malformed) => {
    const { api, fetchApi, signal } = account(null);
    await expect(
      inviteTeamEmails(api, teamId, [good, malformed], signal),
    ).rejects.toThrow(TypeError);
    expect(fetchApi).not.toHaveBeenCalled();
  },
);

test("validates addresses before dispatch and respects account cancellation", async () => {
  const { api, fetchApi, signal } = account(null);
  await expect(inviteTeamEmails(api, teamId, [], signal)).rejects.toThrow(
    TypeError,
  );
  await expect(
    inviteTeamEmails(api, teamId, [good, good.toUpperCase()], signal),
  ).rejects.toThrow(TypeError);
  const cancelled = new AbortController();
  cancelled.abort();
  await expect(
    inviteTeamEmails(api, teamId, addresses, cancelled.signal),
  ).rejects.toThrow("aborted");
  expect(fetchApi).not.toHaveBeenCalled();
});

test("classifies a mixed receipt from one signed guest invitation with the selected channels", async () => {
  const { api, fetchApi, signal } = account([
    { email: good, error: null },
    {
      email: rejected,
      error: {
        id: "api.team.invite_members.invalid_email.app_error",
        status_code: 400,
      },
    },
  ]);
  const channel = "c".repeat(26);
  await expect(
    inviteTeamGuests(api, teamId, [channel], addresses, signal),
  ).resolves.toEqual({
    kind: "results",
    results: new Map([
      [good, "accepted"],
      [rejected, "refused"],
    ]),
  });
  expect(fetchApi).toHaveBeenCalledExactlyOnceWith(
    `https://workspace.example.test/chat/api/v4/teams/${teamId}/invite-guests/email?graceful=true`,
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ emails: addresses, channels: [channel] }),
      headers: expect.objectContaining({
        Authorization: "Bearer fixture-account",
      }),
      signal,
    }),
  );
  expect(() => inviteTeamGuests(api, teamId, [], [good], signal)).toThrow(
    TypeError,
  );
  expect(() =>
    inviteTeamGuests(api, teamId, [channel, channel], [good], signal),
  ).toThrow(TypeError);
  expect(fetchApi).toHaveBeenCalledOnce();
});

test.each([
  [501, "api.team.invite_members.disabled.app_error", "disabled"],
  [501, "api.team.invite_guests_to_channels.license.error", "unconfirmed"],
  [501, "api.team.invite_guests_to_channels.disabled.error", "unconfirmed"],
  [403, "api.team.invite_guests_to_channels.disabled.error", "unconfirmed"],
] as const)(
  "classifies invitation setting and license refusals per endpoint (%s %s)",
  async (status, id, memberOutcome) => {
    const { api, fetchApi, signal } = account(
      { id, status_code: status },
      status,
    );
    await expect(
      inviteTeamGuests(api, teamId, ["c".repeat(26)], [good], signal),
    ).resolves.toEqual({ kind: "disabled" });
    await expect(
      inviteTeamEmails(api, teamId, [good], signal),
    ).resolves.toEqual({
      kind: memberOutcome,
    });
    expect(fetchApi).toHaveBeenCalledTimes(2);
  },
);

test.each([
  "api.team.invite_guests.channel_in_invalid_team.app_error",
  "model.guest.is_valid.channels.app_error",
  "model.guest.is_valid.email.app_error",
])(
  "recognizes pre-send rejections only for guest invitations (%s)",
  async (id) => {
    const { api, fetchApi, signal } = account(
      {
        id,
        status_code: 400,
      },
      400,
    );
    await expect(
      inviteTeamGuests(api, teamId, ["c".repeat(26)], [good], signal),
    ).resolves.toMatchObject({ kind: "refused" });
    await expect(
      inviteTeamEmails(api, teamId, [good], signal),
    ).resolves.toEqual({
      kind: "unconfirmed",
    });
    expect(fetchApi).toHaveBeenCalledTimes(2);
  },
);

test.each([
  ["invalid JSON", () => new Response("<html>Gateway error</html>")],
  ["a non-array response", () => Response.json({ email: good, error: null })],
  ["a null receipt", () => Response.json([null])],
])("keeps guest invitations unconfirmed after %s", async (_label, response) => {
  const { api, fetchApi, signal } = account(null);
  fetchApi.mockResolvedValueOnce(response());
  await expect(
    inviteTeamGuests(api, teamId, ["c".repeat(26)], [good], signal),
  ).resolves.toEqual({ kind: "unconfirmed" });
  expect(fetchApi).toHaveBeenCalledOnce();
});

test("keeps a lost guest invitation response unconfirmed without retrying", async () => {
  const { api, fetchApi, signal } = account(null);
  fetchApi.mockRejectedValueOnce(new TypeError("Network connection closed"));
  await expect(
    inviteTeamGuests(api, teamId, ["c".repeat(26)], [good], signal),
  ).resolves.toEqual({ kind: "unconfirmed" });
  expect(fetchApi).toHaveBeenCalledOnce();
});
