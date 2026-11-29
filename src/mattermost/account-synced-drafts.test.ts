import { expect, test, vi } from "vitest";
import { Configuration } from "../../vendor/mattermost/index.js";
import { accountSyncedDrafts } from "./account-synced-drafts.ts";

const userId = "u".repeat(26);
const teamId = "t".repeat(26);
const channelId = "c".repeat(26);
const rootId = "r".repeat(26);
const connectionId = "w".repeat(26);
const address = { channelId, rootId };
const wire = {
  user_id: userId,
  channel_id: channelId,
  root_id: rootId,
  message: "One confirmed draft",
  create_at: 10,
  update_at: 20,
  delete_at: 0,
};

function setup(
  answer: (request: Request) => Response | Promise<Response>,
  socketId: string | null = null,
  settings: { config?: Response; preferences?: Response } = {},
) {
  const send = vi.fn(async (input: URL | RequestInfo, init?: RequestInit) => {
    const request = new Request(input, init);
    const { pathname } = new URL(request.url);
    if (pathname === "/api/v4/config/client")
      return settings.config ?? Response.json({ AllowSyncedDrafts: "true" });
    if (pathname === "/api/v4/users/me/preferences")
      return settings.preferences ?? Response.json(null);
    return answer(request);
  });
  const account = accountSyncedDrafts(
    new Configuration({
      basePath: "https://mattermost.example.test",
      accessToken: "fixture",
      fetchApi: send,
    }),
    userId,
    (read, signal) => read(signal ?? new AbortController().signal),
    async () => socketId,
  );
  return { account, send };
}

test("a lost POST is unconfirmed, then an explicit GET observes the one stored draft", async () => {
  const draft = vi.fn(async (request: Request) => {
    if (request.method === "POST") {
      expect(request.headers.get("Connection-Id")).toBe(connectionId);
      expect(await request.json()).toEqual({
        channel_id: channelId,
        root_id: rootId,
        message: wire.message,
        create_at: wire.create_at,
      });
      throw new TypeError("Lost after delivery");
    }
    expect(request.headers.get("Connection-Id")).toBeNull();
    return Response.json([wire]);
  });
  const { account } = setup(draft, connectionId);

  await expect(
    account.upsertSyncedDraft(address, {
      message: wire.message,
      createAt: wire.create_at,
    }),
  ).resolves.toEqual({ kind: "unconfirmed" });
  expect(draft).toHaveBeenCalledTimes(1);

  await expect(account.readSyncedDrafts(teamId)).resolves.toMatchObject({
    kind: "available",
    teamId,
    drafts: [{ ...address, userId, message: wire.message, fileIds: [] }],
  });
  expect(draft.mock.calls.map(([request]) => request.method)).toEqual([
    "POST",
    "GET",
  ]);
});

test("the account draft read preserves cancellation before response headers", async () => {
  let received!: () => void;
  const requested = new Promise<void>((resolve) => {
    received = resolve;
  });
  const { account } = setup((request) => {
    received();
    return new Promise((_, reject) => {
      request.signal.addEventListener(
        "abort",
        () => reject(request.signal.reason),
        { once: true },
      );
    });
  });
  const controller = new AbortController();
  const reason = new Error("Stop this draft snapshot");
  const pending = expect(
    account.readSyncedDrafts(teamId, controller.signal),
  ).rejects.toBe(reason);
  await requested;
  controller.abort(reason);
  await pending;
});

test.each([
  [{ ...wire, user_id: "o".repeat(26) }],
  [{ ...wire, channel_id: "me" }],
  [{ ...wire, root_id: "short" }],
  [wire, wire],
])(
  "rejects a server snapshot with an invalid owner or address",
  async (...rows) => {
    const { account } = setup(() => Response.json(rows));
    await expect(account.readSyncedDrafts(teamId)).rejects.toThrow(TypeError);
  },
);

test("a failure loading signed settings prevents mutations and differs from opt-out", async () => {
  const draft = vi.fn(() => Response.json(wire, { status: 201 }));
  for (const settings of [
    { config: Response.json({ status_code: 503 }, { status: 503 }) },
    { preferences: Response.json({ status_code: 503 }, { status: 503 }) },
    {
      preferences: Response.json([
        {
          user_id: "o".repeat(26),
          category: "advanced_settings",
          name: "sync_drafts",
          value: "true",
        },
      ]),
    },
  ]) {
    const { account } = setup(draft, null, settings);
    await expect(
      account.upsertSyncedDraft(address, { message: "No draft write" }),
    ).rejects.toBeDefined();
  }

  const { account, send } = setup(draft, null, {
    config: Response.json({ AllowSyncedDrafts: "false" }),
  });
  await expect(account.deleteSyncedDraft(address)).resolves.toEqual({
    kind: "disabled",
    scope: "installation",
  });
  expect(send).toHaveBeenCalledTimes(1);
  expect(draft).not.toHaveBeenCalled();
});

test("only a signed refusal or an exact acknowledgment settles a draft mutation", async () => {
  const requests: Request[] = [];
  const replies = [
    Response.json({ id: "fixture.denied", status_code: 403 }, { status: 403 }),
    Response.json({ ...wire, channel_id: "o".repeat(26) }, { status: 201 }),
    Response.json(null, { status: 201 }),
    Response.json({ status: "OK" }),
    Response.json({ status: "OK" }, { status: 201 }),
  ];
  const { account } = setup((request) => {
    requests.push(request);
    const reply = replies.shift();
    if (!reply) throw Error("Unexpected draft request");
    return reply;
  });
  await expect(
    account.upsertSyncedDraft(address, { message: "Denied" }),
  ).resolves.toEqual({
    kind: "refused",
    refusal: { status: 403, code: "fixture.denied", message: null },
  });
  await expect(
    account.upsertSyncedDraft(address, { message: "Wrong receipt" }),
  ).resolves.toEqual({ kind: "unconfirmed" });
  await expect(
    account.upsertSyncedDraft(address, {
      message: "",
      fileIds: ["f".repeat(26)],
    }),
  ).resolves.toEqual({ kind: "absent" });
  await expect(account.deleteSyncedDraft(address)).resolves.toEqual({
    kind: "deleted",
  });
  await expect(account.deleteSyncedDraft({ channelId })).resolves.toEqual({
    kind: "unconfirmed",
  });
  expect(requests.slice(3).map(({ url }) => new URL(url).pathname)).toEqual([
    `/api/v4/users/me/channels/${channelId}/drafts/${rootId}`,
    `/api/v4/users/me/channels/${channelId}/drafts`,
  ]);
  expect(
    requests.every((request) => !request.headers.has("Connection-Id")),
  ).toBe(true);
});

test("only a confirmed signed list refusal or disablement can change storage visibility", async () => {
  const denied = {
    id: "api.context.permissions.app_error",
    status_code: 403,
  };
  const disabled = { id: "api.drafts.disabled.app_error", status_code: 501 };
  const response = (body: object, status: number) =>
    Response.json(body, { status });
  const { account } = setup(() => response(denied, 403));
  await expect(account.readSyncedDrafts(teamId)).rejects.toMatchObject({
    response: { status: 403 },
  });
  await expect(account.readListForStorage(teamId)).resolves.toEqual({
    kind: "forbidden",
  });
  await expect(
    setup(() => response(disabled, 501)).account.readListForStorage(teamId),
  ).resolves.toEqual({ kind: "disabled", scope: "installation" });
  for (const { account } of [
    setup(() => response({}, 403)),
    setup(() => response({}, 501)),
    setup(() => Response.json([]), null, {
      preferences: response(denied, 403),
    }),
    setup(() => Response.json([wire], { status: 206 })),
    setup(() => Response.json([wire, { ...wire, root_id: "invalid" }])),
  ]) {
    await expect(account.readListForStorage(teamId)).rejects.toThrow();
  }
});
