// @vitest-environment node
import { invoke } from "@tauri-apps/api/core";
import { beforeEach, expect, test, vi } from "vitest";
import {
  openAccountRestConnection,
  openNativeRestConnection,
} from "./native-rest.ts";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const ipc = vi.mocked(invoke);
const user = "u".repeat(26);
const peer = "p".repeat(26);
const teamId = "t".repeat(26);
const channelId = "c".repeat(26);
const otherId = "x".repeat(26);
const server = "https://fixture.example.test/install/chat";
const endpoint = `${server}/api/v4/channels`;
const target = { teamId, channelId };
const draft = { type: "P", name: "releases", displayName: "Releases" } as const;
const channel = { id: channelId, team_id: teamId, type: "P", delete_at: 0 };
const applied = { kind: "applied", channelId };

type WireRequest = {
  connection: number;
  exchange: number;
  method: string;
  url: string;
  headers: [string, string][];
  body?: string;
};

beforeEach(() => {
  ipc.mockReset();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function fixture(
  respond: (request: WireRequest) => Response | Promise<Response>,
) {
  const writes: WireRequest[] = [];
  const bodies = new Map<number, ReadableStreamDefaultReader<Uint8Array>>();
  let exchange = 20;
  ipc.mockImplementation(async (command, args) => {
    switch (command) {
      case "open_rest_connection":
        return (args as { userId?: string }).userId === user ? 5 : 9;
      case "prepare_rest_request":
        return ++exchange;
      case "send_rest_request": {
        const request = args as WireRequest;
        writes.push(request);
        const response = await respond(request);
        if (response.body)
          bodies.set(request.exchange, response.body.getReader());
        return {
          status: response.status,
          headers: [...response.headers],
          hasBody: !!response.body,
        };
      }
      case "read_rest_body": {
        const result = await bodies.get((args as WireRequest).exchange)?.read();
        return result?.value?.buffer ?? new ArrayBuffer(0);
      }
      case "cancel_rest_request":
      case "close_rest_connection":
        return;
      default:
        throw Error(`Unexpected IPC: ${command}`);
    }
  });
  return writes;
}

test("creates O and P channels with exactly the supplied fields on the signed prefix", async () => {
  const writes = fixture(({ body }) =>
    Response.json(
      {
        ...channel,
        type: JSON.parse(body as string).type,
        display_name: "Server title",
      },
      { status: 201 },
    ),
  );
  const account = await openAccountRestConnection(server, user);
  await expect(
    account.createTeamChannel(teamId, { ...draft, type: "O" }),
  ).resolves.toEqual(applied);
  await expect(
    account.createTeamChannel(teamId, {
      ...draft,
      header: "",
      purpose: "Next",
    }),
  ).resolves.toEqual(applied);
  expect(writes).toEqual([
    {
      connection: 5,
      exchange: 21,
      method: "POST",
      url: endpoint,
      headers: [["content-type", "application/json"]],
      body: JSON.stringify({
        team_id: teamId,
        name: draft.name,
        display_name: draft.displayName,
        type: "O",
      }),
    },
    {
      connection: 5,
      exchange: 22,
      method: "POST",
      url: endpoint,
      headers: [["content-type", "application/json"]],
      body: JSON.stringify({
        team_id: teamId,
        name: draft.name,
        display_name: draft.displayName,
        purpose: "Next",
        header: "",
        type: "P",
      }),
    },
  ]);
});

test("patches only the changed fields, including clearing the header and purpose", async () => {
  const writes = fixture(() => Response.json(channel));
  const account = await openAccountRestConnection(server, user);
  await expect(
    account.patchTeamChannel(target, { header: "", purpose: "" }),
  ).resolves.toEqual(applied);
  await expect(
    account.patchTeamChannel(target, {
      name: "calendar",
      displayName: "Calendar",
    }),
  ).resolves.toEqual(applied);
  expect(
    writes.map(({ method, url, body }) => [
      method,
      url,
      body && JSON.parse(body),
    ]),
  ).toEqual([
    ["PUT", `${endpoint}/${channelId}/patch`, { header: "", purpose: "" }],
    [
      "PUT",
      `${endpoint}/${channelId}/patch`,
      { name: "calendar", display_name: "Calendar" },
    ],
  ]);
});

const openPrivacyChannel = {
  ...channel,
  type: "O",
  display_name: "Release planning",
  name: "release-planning",
};

test("converts the exact signed active channel with only a privacy field", async () => {
  const writes = fixture(({ method }) =>
    Response.json(method === "GET" ? openPrivacyChannel : channel),
  );
  const account = await openAccountRestConnection(server, user);
  await expect(account.makeTeamChannelPrivate(target)).resolves.toEqual(
    applied,
  );
  expect(
    writes.map(({ connection, method, url, body }) => [
      connection,
      method,
      url,
      body,
    ]),
  ).toEqual([
    [5, "GET", `${endpoint}/${channelId}`, undefined],
    [5, "PUT", `${endpoint}/${channelId}/privacy`, '{"privacy":"P"}'],
  ]);
});

test.each([
  [{ type: "P" }, applied],
  [{ delete_at: 20 }, { kind: "unconfirmed" }],
  [{ name: "town-square" }, { kind: "unconfirmed" }],
  [{ team_id: otherId }, { kind: "unconfirmed" }],
  [{ id: otherId }, { kind: "unconfirmed" }],
] as const)(
  "reconciles an already private channel and does not write outside the confirmed target (%j)",
  async (details, expected) => {
    const writes = fixture(() =>
      Response.json({ ...openPrivacyChannel, ...details }),
    );
    const account = await openAccountRestConnection(server, user);
    await expect(account.makeTeamChannelPrivate(target)).resolves.toEqual(
      expected,
    );
    expect(writes.map(({ method }) => method)).toEqual(["GET"]);
  },
);

test.each([
  () => Response.json({ ...channel, type: "O" }),
  () => Response.json({ ...channel, delete_at: 20 }),
  () => Response.json({ ...channel, id: otherId }),
  () => {
    throw "network";
  },
])(
  "does not confirm or repeat an uncertain privacy write",
  async (response) => {
    const writes = fixture(({ method }) =>
      method === "GET" ? Response.json(openPrivacyChannel) : response(),
    );
    const account = await openAccountRestConnection(server, user);
    await expect(account.makeTeamChannelPrivate(target)).resolves.toEqual({
      kind: "unconfirmed",
    });
    expect(writes.map(({ method }) => method)).toEqual(["GET", "PUT"]);
  },
);

test.each(["O", "P"])(
  "matches privacy on a channel without a display name (%s)",
  async (type) => {
    const unnamed = { ...openPrivacyChannel, display_name: "", type };
    const writes = fixture(({ method }) =>
      Response.json(method === "GET" ? unnamed : { ...unnamed, type: "P" }),
    );
    const account = await openAccountRestConnection(server, user);
    await expect(account.makeTeamChannelPrivate(target)).resolves.toEqual(
      applied,
    );
    expect(writes.map(({ method }) => method)).toEqual(
      type === "P" ? ["GET"] : ["GET", "PUT"],
    );
  },
);

test("reports a signed conversion after the same channel moved to another team", async () => {
  const writes = fixture(({ method }) =>
    Response.json(
      method === "GET" ? openPrivacyChannel : { ...channel, team_id: otherId },
    ),
  );
  const account = await openAccountRestConnection(server, user);
  await expect(account.makeTeamChannelPrivate(target)).resolves.toEqual({
    kind: "moved",
    channelId,
    teamId: otherId,
  });
  expect(writes.map(({ method }) => method)).toEqual(["GET", "PUT"]);
});

test.each([
  ["wrong creation status", "create", () => Response.json(channel)],
  [
    "wrong creation type",
    "create",
    () => Response.json({ ...channel, type: "O" }, { status: 201 }),
  ],
  [
    "no active creation",
    "create",
    () => Response.json({ ...channel, delete_at: 1 }, { status: 201 }),
  ],
  [
    "invalid creation ID",
    "create",
    () => Response.json({ ...channel, id: "invalid" }, { status: 201 }),
  ],
  [
    "another creation team",
    "create",
    () => Response.json({ ...channel, team_id: otherId }, { status: 201 }),
  ],
  [
    "another patch channel",
    "patch",
    () => Response.json({ ...channel, id: otherId }),
  ],
  [
    "another patch team",
    "patch",
    () => Response.json({ ...channel, team_id: otherId }),
  ],
  ["partial patch payload", "patch", () => Response.json({ id: channelId })],
  ["malformed patch payload", "patch", () => new Response("invalid JSON")],
  [
    "bare proxy rejection",
    "patch",
    () => new Response("denied", { status: 403 }),
  ],
  [
    "lost reply",
    "patch",
    () => {
      throw "network";
    },
  ],
] as const)(
  "reports %s as unconfirmed after one write",
  async (_case, action, response) => {
    const writes = fixture(response);
    const account = await openAccountRestConnection(server, user);
    const result =
      action === "create"
        ? account.createTeamChannel(teamId, draft)
        : account.patchTeamChannel(target, { header: "" });
    await expect(result).resolves.toEqual({ kind: "unconfirmed" });
    expect(writes).toHaveLength(1);
  },
);

test.each([
  [400, "app.channel.create_channel.exists.app_error"],
  [403, "api.context.permissions.app_error"],
  [401, "api.context.session_expired.app_error"],
] as const)(
  "preserves the existing confirmed error rules for status %s",
  async (status, code) => {
    const writes = fixture(() =>
      Response.json(
        { status_code: status, id: code, message: "Server reply" },
        { status },
      ),
    );
    const account = await openAccountRestConnection(server, user);
    await expect(account.createTeamChannel(teamId, draft)).resolves.toEqual(
      status === 401
        ? { kind: "unauthorized" }
        : {
            kind: "refused",
            refusal: { status, code, message: "Server reply" },
          },
    );
    expect(writes).toHaveLength(1);
  },
);

test("only an open account exposes these commands and validates their local arguments", async () => {
  const writes = fixture(() => Response.json(channel));
  const unsigned = await openNativeRestConnection(server);
  expect(unsigned).not.toHaveProperty("createTeamChannel");
  expect(unsigned).not.toHaveProperty("patchTeamChannel");
  const account = await openAccountRestConnection(server, user);
  await expect(account.createTeamChannel("wrong-team", draft)).rejects.toThrow(
    TypeError,
  );
  await expect(account.patchTeamChannel(target, {})).rejects.toThrow(TypeError);
  await expect(
    account.patchTeamChannel({ ...target, channelId: "wrong" }, { header: "" }),
  ).rejects.toThrow(TypeError);
  expect(writes).toEqual([]);
  expect(ipc).not.toHaveBeenCalledWith(
    "prepare_rest_request",
    expect.anything(),
  );
});

test("closing an account cancels the exchange and the next account uses its own native handle", async () => {
  const started = deferred<void>();
  const held = deferred<Response>();
  const writes = fixture(({ connection }) => {
    if (connection !== 5)
      return Response.json({ ...channel, id: otherId }, { status: 201 });
    started.resolve();
    return held.promise;
  });
  const account = await openAccountRestConnection(server, user);
  const first = expect(account.createTeamChannel(teamId, draft)).rejects.toBe(
    "cancelled",
  );
  await started.promise;
  await account.close();
  const next = await openAccountRestConnection(server, peer);
  await expect(next.createTeamChannel(teamId, draft)).resolves.toEqual({
    kind: "applied",
    channelId: otherId,
  });
  held.resolve(Response.json(channel, { status: 201 }));
  await first;
  await expect(account.createTeamChannel(teamId, draft)).rejects.toBe(
    "unknown_connection",
  );
  expect(ipc).toHaveBeenCalledWith("open_rest_connection", {
    basePath: server,
    userId: user,
  });
  expect(ipc).toHaveBeenCalledWith("open_rest_connection", {
    basePath: server,
    userId: peer,
  });
  expect(ipc).toHaveBeenCalledWith("cancel_rest_request", {
    connection: 5,
    exchange: 21,
  });
  expect(writes.map(({ connection }) => connection)).toEqual([5, 9]);
});

test("archives and restores by the same channel ID with one bodyless request each", async () => {
  const writes = fixture(({ method }) =>
    Response.json(method === "DELETE" ? { status: "OK" } : channel),
  );
  const account = await openAccountRestConnection(server, user);
  await expect(
    account.changeTeamChannelArchive(target, "archive"),
  ).resolves.toEqual(applied);
  await expect(
    account.changeTeamChannelArchive(target, "restore"),
  ).resolves.toEqual(applied);
  expect(writes).toEqual([
    {
      connection: 5,
      exchange: 21,
      headers: [],
      method: "DELETE",
      url: `${endpoint}/${channelId}`,
    },
    {
      connection: 5,
      exchange: 22,
      headers: [],
      method: "POST",
      url: `${endpoint}/${channelId}/restore`,
    },
  ]);
});

test.each([
  ["the wrong HTTP status", "archive", { status: "OK" }, 202],
  ["an incomplete acknowledgement", "archive", { status: "pending" }, 200],
  ["an empty receipt", "restore", null, 200],
  ["another channel ID", "restore", { ...channel, id: otherId }, 200],
  ["another team ID", "restore", { ...channel, team_id: otherId }, 200],
  ["an archived channel", "restore", { ...channel, delete_at: 1 }, 200],
  ["a missing deletion time", "restore", { ...channel, delete_at: null }, 200],
  ["a direct channel", "restore", { ...channel, type: "D" }, 200],
] as const)(
  "returns unconfirmed on %s after exactly one attempt",
  async (_case, action, body, status) => {
    const writes = fixture(() => Response.json(body, { status }));
    const account = await openAccountRestConnection(server, user);
    await expect(
      account.changeTeamChannelArchive(target, action),
    ).resolves.toEqual({ kind: "unconfirmed" });
    expect(writes).toHaveLength(1);
  },
);

test.each(["archive", "restore"] as const)(
  "a lost %s response never sends another request",
  async (action) => {
    const writes = fixture(() => {
      throw "network";
    });
    const account = await openAccountRestConnection(server, user);
    await expect(
      account.changeTeamChannelArchive(target, action),
    ).resolves.toEqual({ kind: "unconfirmed" });
    expect(writes).toHaveLength(1);
  },
);

test("reports a confirmed refusal to restore", async () => {
  const writes = fixture(() =>
    Response.json(
      { status_code: 403, id: "api.context.permissions.app_error" },
      { status: 403 },
    ),
  );
  const account = await openAccountRestConnection(server, user);
  await expect(
    account.changeTeamChannelArchive(target, "restore"),
  ).resolves.toEqual({
    kind: "refused",
    refusal: {
      status: 403,
      code: "api.context.permissions.app_error",
      message: null,
    },
  });
  expect(writes).toHaveLength(1);
});

test("cancels before sending and rejects an invalid archive action", async () => {
  const writes = fixture(() => Response.json({ status: "OK" }));
  expect(await openNativeRestConnection(server)).not.toHaveProperty(
    "changeTeamChannelArchive",
  );
  const account = await openAccountRestConnection(server, user);
  const stop = new Error("Window changed");
  await expect(
    account.changeTeamChannelArchive(
      target,
      "archive",
      AbortSignal.abort(stop),
    ),
  ).rejects.toBe(stop);
  await expect(
    Reflect.apply(account.changeTeamChannelArchive, undefined, [
      target,
      "delete",
    ]),
  ).rejects.toThrow(TypeError);
  expect(writes).toEqual([]);
  expect(ipc).not.toHaveBeenCalledWith(
    "prepare_rest_request",
    expect.anything(),
  );
});

test("a late restore receipt stays with the retired account", async () => {
  const started = deferred<void>();
  const held = deferred<Response>();
  const writes = fixture(({ connection }) => {
    if (connection !== 5) return Response.json({ ...channel, id: otherId });
    started.resolve();
    return held.promise;
  });
  const account = await openAccountRestConnection(server, user);
  const abandoned = expect(
    account.changeTeamChannelArchive(target, "restore"),
  ).rejects.toBe("cancelled");
  await started.promise;
  await account.close();
  const next = await openAccountRestConnection(server, peer);
  await expect(
    next.changeTeamChannelArchive({ ...target, channelId: otherId }, "restore"),
  ).resolves.toEqual({ kind: "applied", channelId: otherId });
  held.resolve(Response.json(channel));
  await abandoned;
  expect(writes.map(({ connection, url }) => [connection, url])).toEqual([
    [5, `${endpoint}/${channelId}/restore`],
    [9, `${endpoint}/${otherId}/restore`],
  ]);
});
