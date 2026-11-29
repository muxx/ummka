import { invoke } from "@tauri-apps/api/core";
import { beforeEach, expect, test, vi } from "vitest";
import { FetchError, ResponseError } from "../../vendor/mattermost/index.js";
import { openAccountRestConnection } from "./native-rest.ts";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const ipc = vi.mocked(invoke);
const userId = "u".repeat(26);
const peer = "p".repeat(26);
const team = "t".repeat(26);
const id = "c".repeat(26);
const server = "https://mm.example.test/base";

beforeEach(() => {
  ipc.mockReset();
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function fixture(
  kind: string,
  name: string,
  options: {
    shown?: boolean;
    read?: { category: string; name: string };
    requestError?: string;
    response?: string;
    status?: number;
    delaySidebar?: Promise<unknown>;
    delayReceipt?: Promise<unknown>;
    selected?: string;
  } = {},
) {
  const writes: {
    user_id: string;
    category: string;
    name: string;
    value: string;
  }[][] = [];
  let bodyRead = false;
  ipc.mockImplementation(async (command, args) => {
    switch (command) {
      case "open_rest_connection":
        return 17;
      case "read_team_sidebar":
        expect(args).toEqual({ rid: 17, teamId: team });
        await options.delaySidebar;
        return {
          data: { channels: [{ id, name, kind }], categories: [] },
          selectedChannel: options.selected ?? null,
        };
      case "begin_conversation_visibility_write": {
        expect(args).toMatchObject({ rid: 17, teamId: team });
        const { channelId, desired } = args as {
          channelId: string;
          desired: boolean;
        };
        if (channelId !== id || !["D", "G"].includes(kind)) return null;
        return desired && options.shown
          ? { kind: "alreadyShown" }
          : {
              kind: "reserved",
              version: "0",
              reservation: 19,
              needsVerification: false,
            };
      }
      case "read_conversation_visibility_version": {
        expect(args).toMatchObject({ rid: 17, teamId: team });
        const { channelId } = args as { channelId: string };
        return channelId === id && ["D", "G"].includes(kind)
          ? { version: "0" }
          : null;
      }
      case "end_conversation_visibility_write":
        expect(args).toEqual({ rid: 17, reservation: 19 });
        return;
      case "store_conversation_visibility":
        expect(args).toMatchObject({
          rid: 17,
          teamId: team,
          channelId: id,
          expected: "0",
          reservation: options.read ? undefined : 19,
        });
        return true;
      case "prepare_rest_request":
        return 18;
      case "send_rest_request":
        if (options.read) {
          expect(args).toMatchObject({
            connection: 17,
            exchange: 18,
            method: "GET",
            url: `${server}/api/v4/users/me/preferences/${options.read.category}/name/${options.read.name}`,
          });
          expect((args as { body?: unknown }).body).toBeUndefined();
        } else {
          expect(args).toMatchObject({
            connection: 17,
            exchange: 18,
            method: "PUT",
            url: `${server}/api/v4/users/me/preferences`,
          });
          writes.push(JSON.parse((args as { body: string }).body));
        }
        await options.delayReceipt;
        if (options.requestError) throw options.requestError;
        return {
          status: options.status ?? 200,
          headers: [["content-type", "application/json"]],
          hasBody: options.status !== 204,
        };
      case "read_rest_body": {
        if (bodyRead) return new ArrayBuffer(0);
        bodyRead = true;
        const encoded = new TextEncoder().encode(
          options.response ?? '{"status":"OK"}',
        );
        const buffer = new ArrayBuffer(encoded.length);
        new Uint8Array(buffer).set(encoded);
        return buffer;
      }
      case "cancel_rest_request":
      case "close_rest_connection":
        return;
      default:
        throw new Error(`Unexpected IPC: ${command}`);
    }
  });
  return writes;
}

test.each([
  ["D", `${userId}__${peer}`, "direct_channel_show", peer],
  ["D", `${peer}__${userId}`, "direct_channel_show", peer],
  ["D", `${userId}__${userId}`, "direct_channel_show", userId],
  ["G", "opaque-group", "group_channel_show", id],
])(
  "opens a known %s channel from local membership with two personal preferences",
  async (kind, name, category, key) => {
    const writes = fixture(kind, name);
    const account = await openAccountRestConnection(server, userId);
    const now = Date.now();
    await expect(account.reopenKnownConversation(team, id)).resolves.toBe(
      "confirmed",
    );
    expect(writes).toEqual([
      [
        { user_id: userId, category, name: key, value: "true" },
        {
          user_id: userId,
          category: "channel_open_time",
          name: id,
          value: expect.stringMatching(/^[1-9]\d+$/),
        },
      ],
    ]);
    const rows = writes[0];
    expect(Number(rows[1].value)).toBeGreaterThanOrEqual(now);
    expect(Number(rows[1].value)).toBeLessThanOrEqual(Date.now());
  },
);

test.each([
  ["D", `${userId}__${peer}`],
  ["G", "opaque-group"],
])("keeps a saved visible %s out of the network", async (kind, name) => {
  const writes = fixture(kind, name, { shown: true });
  const account = await openAccountRestConnection(server, userId);
  await expect(account.reopenKnownConversation(team, id)).resolves.toBe(
    "alreadyShown",
  );
  expect(writes).toEqual([]);
});

test.each([
  ["D", `${userId}__${peer}`, "direct_channel_show", peer],
  ["D", `${peer}__${userId}`, "direct_channel_show", peer],
  ["D", `${userId}__${userId}`, "direct_channel_show", userId],
  ["G", "opaque-group", "group_channel_show", id],
])(
  "closes known %s using only its visibility key even while saved as hidden",
  async (kind, name, category, key) => {
    const writes = fixture(kind, name);
    const account = await openAccountRestConnection(server, userId);
    await expect(account.closeKnownConversation(team, id)).resolves.toBe(
      "confirmed",
    );
    expect(writes).toEqual([
      [{ user_id: userId, category, name: key, value: "false" }],
    ]);
    expect(ipc.mock.calls.map(([command]) => command)).toEqual([
      "open_rest_connection",
      "read_team_sidebar",
      "begin_conversation_visibility_write",
      "prepare_rest_request",
      "send_rest_request",
      "read_rest_body",
      "read_rest_body",
      "store_conversation_visibility",
      "end_conversation_visibility_write",
    ]);
  },
);

test.each([
  ["O", "ordinary", id],
  ["P", "private", id],
  ["D", `${peer}__${peer}`, id],
  ["D", "bad", id],
  ["D", `${userId}__${peer}`, "x".repeat(26)],
  ["G", "group", "invalid"],
])(
  "rejects unsuitable %s membership before a signed write",
  async (kind, name, target) => {
    const writes = fixture(kind, name);
    const account = await openAccountRestConnection(server, userId);
    await expect(
      account.reopenKnownConversation(team, target),
    ).rejects.toThrow();
    await expect(
      account.closeKnownConversation(team, target),
    ).rejects.toThrow();
    await expect(
      account.readKnownConversationVisibility(team, target),
    ).rejects.toThrow();
    expect(writes).toEqual([]);
    expect(
      ipc.mock.calls.some(([command]) => command === "prepare_rest_request"),
    ).toBe(false);
  },
);

for (const method of [
  "reopenKnownConversation",
  "closeKnownConversation",
] as const) {
  test.each([
    [201, '{"status":"OK"}'],
    [200, '{"status":"FAIL"}'],
    [200, "{}"],
    [403, "{}"],
  ])(
    `${method}: HTTP %i with %s cannot confirm a change or replace local selection`,
    async (status, response) => {
      const selected = "s".repeat(26);
      fixture("G", "group", { status, response, selected });
      const account = await openAccountRestConnection(server, userId);
      await expect(account[method](team, id)).rejects.toThrow();
      if (status === 201) {
        expect(
          ipc.mock.calls.filter(
            ([command]) => command === "cancel_rest_request",
          ),
        ).toEqual([["cancel_rest_request", { connection: 17, exchange: 18 }]]);
        expect(
          ipc.mock.calls.some(([command]) => command === "read_rest_body"),
        ).toBe(false);
      }
      expect((await account.readTeamSidebar(team))?.selectedChannel).toBe(
        selected,
      );
    },
  );
}

test.each([
  ["reopenKnownConversation", "abort"],
  ["reopenKnownConversation", "retire"],
  ["closeKnownConversation", "abort"],
  ["closeKnownConversation", "retire"],
  ["readKnownConversationVisibility", "abort"],
  ["readKnownConversationVisibility", "retire"],
] as const)(
  "%s: %s during local lookup prevents a late request",
  async (method, action) => {
    const sidebar = deferred();
    const writes = fixture("D", `${userId}__${peer}`, {
      delaySidebar: sidebar.promise,
    });
    const account = await openAccountRestConnection(server, userId);
    const controller = new AbortController();
    const pending = account[method](team, id, controller.signal);
    expect(ipc).toHaveBeenCalledWith("read_team_sidebar", {
      rid: 17,
      teamId: team,
    });
    if (action === "retire") await account.close();
    else controller.abort("cancelled");
    sidebar.resolve();
    await expect(pending).rejects.toBe("cancelled");
    expect(writes).toEqual([]);
    expect(
      ipc.mock.calls.some(([command]) => command === "prepare_rest_request"),
    ).toBe(false);
  },
);

test.each(["reopenKnownConversation", "closeKnownConversation"] as const)(
  "%s: closing the account while the server is replying cannot publish a late receipt",
  async (method) => {
    const receipt = deferred();
    const writes = fixture("G", "opaque", { delayReceipt: receipt.promise });
    const account = await openAccountRestConnection(server, userId);
    const pending = account[method](team, id);
    await vi.waitFor(() => expect(writes).toHaveLength(1));
    await account.close();
    receipt.resolve();
    await expect(pending).rejects.toBe("cancelled");
  },
);

const groupKey = { category: "group_channel_show", name: id };
const groupPreference = { user_id: userId, ...groupKey, value: "false" };

test.each([
  ["D", `${userId}__${peer}`, "direct_channel_show", peer, "false", "closed"],
  ["D", `${peer}__${userId}`, "direct_channel_show", peer, "true", "open"],
  [
    "D",
    `${userId}__${userId}`,
    "direct_channel_show",
    userId,
    "false",
    "closed",
  ],
  ["G", "opaque-group", "group_channel_show", id, "true", "open"],
])(
  "reads %s visibility by exact owner key with only one signed GET",
  async (kind, name, category, key, value, visibility) => {
    fixture(kind, name, {
      read: { category, name: key },
      response: JSON.stringify({ user_id: userId, category, name: key, value }),
    });
    const account = await openAccountRestConnection(server, userId);
    await expect(
      account.readKnownConversationVisibility(team, id),
    ).resolves.toBe(visibility);
    expect(ipc.mock.calls.map(([command]) => command)).toEqual([
      "open_rest_connection",
      "read_conversation_visibility_version",
      "read_team_sidebar",
      "prepare_rest_request",
      "send_rest_request",
      "read_rest_body",
      "read_rest_body",
      "store_conversation_visibility",
    ]);
  },
);

test.each([
  [200, { ...groupPreference, user_id: peer }],
  [200, { ...groupPreference, category: "direct_channel_show" }],
  [200, { ...groupPreference, name: peer }],
  [200, { ...groupPreference, value: false }],
  [200, { ...groupPreference, value: "False" }],
  [200, { ...groupPreference, value: undefined }],
  [200, [groupPreference]],
  [200, { id: "app.preference.get.app_error", status_code: 400 }],
  [200, null],
  [201, groupPreference],
  [204, groupPreference],
])("HTTP %i with %j cannot confirm visibility", async (status, body) => {
  fixture("G", "group", {
    read: groupKey,
    response: JSON.stringify(body),
    status,
  });
  const account = await openAccountRestConnection(server, userId);
  await expect(
    account.readKnownConversationVisibility(team, id),
  ).rejects.toThrow(TypeError);
  expect(
    ipc.mock.calls.filter(([command]) => command === "send_rest_request"),
  ).toHaveLength(1);
});

test.each([
  [400, "app.preference.get.app_error"],
  [400, "api.context.invalid_param.app_error"],
  [401, "api.context.session_expired.app_error"],
  [403, "api.context.permissions.app_error"],
  [503, "fixture.unavailable"],
])("preserves HTTP %i and original AppError %s", async (status, code) => {
  const body = {
    id: code,
    message: "Could not read preference",
    status_code: status,
  };
  fixture("G", "group", {
    read: groupKey,
    response: JSON.stringify(body),
    status,
  });
  const account = await openAccountRestConnection(server, userId);
  const error = await account
    .readKnownConversationVisibility(team, id)
    .catch((error) => error);
  expect(error).toBeInstanceOf(ResponseError);
  expect(error.response.status).toBe(status);
  await expect(error.response.json()).resolves.toEqual(body);
  expect(
    ipc.mock.calls.filter(([command]) => command === "send_rest_request"),
  ).toHaveLength(1);
});

test("preserves transport failure without retrying", async () => {
  fixture("G", "group", { read: groupKey, requestError: "network" });
  const account = await openAccountRestConnection(server, userId);
  const error = await account
    .readKnownConversationVisibility(team, id)
    .catch((error) => error);
  expect(error).toBeInstanceOf(FetchError);
  expect(error.cause.cause).toBe("network");
  expect(
    ipc.mock.calls.filter(([command]) => command === "send_rest_request"),
  ).toHaveLength(1);
});

test.each(["abort", "retire"] as const)(
  "%s prevents delivery of a delayed exact preference",
  async (action) => {
    const receipt = deferred();
    fixture("G", "group", {
      read: groupKey,
      response: JSON.stringify(groupPreference),
      delayReceipt: receipt.promise,
    });
    const account = await openAccountRestConnection(server, userId);
    const controller = new AbortController();
    const pending = account
      .readKnownConversationVisibility(team, id, controller.signal)
      .catch((error) => error);
    await vi.waitFor(() =>
      expect(
        ipc.mock.calls.filter(([command]) => command === "send_rest_request"),
      ).toHaveLength(1),
    );
    if (action === "retire") await account.close();
    else controller.abort("cancelled");
    receipt.resolve();
    await expect(pending).resolves.toBe("cancelled");
  },
);
