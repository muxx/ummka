import { invoke } from "@tauri-apps/api/core";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  Configuration,
  FetchError,
  ResponseError,
  UsersApi,
} from "../../vendor/mattermost/index.js";
import { accountProfilesFor } from "./account-profile-observations.ts";
import { channelProfile, teammateName } from "./channel-profiles.ts";
import { readMentionPeople } from "./mention-people.ts";
import { openAccountRestConnection } from "./native-rest.ts";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const ipc = vi.mocked(invoke);
const base = "https://chat.example.test/team/chat";
const viewer = "a".repeat(26);
const team = "t".repeat(26);
const channel = "c".repeat(26);
const inside = "i".repeat(26);
const remote = "r".repeat(26);
const outside = "o".repeat(26);

afterEach(() => ipc.mockReset());

type Reply = { status?: number; body?: unknown };
function jsonBytes(body: unknown) {
  const encoded = new TextEncoder().encode(JSON.stringify(body));
  const bytes = new Uint8Array(encoded.length);
  bytes.set(encoded);
  return bytes.buffer;
}

function fixture(response: (url: URL, connection: number) => Reply) {
  let next = 0;
  const bodies = new Map<number, ArrayBuffer>();
  ipc.mockImplementation(async (op, args) => {
    const request = args as {
      connection: number;
      exchange: number;
      url: string;
    };
    if (op === "open_rest_connection" || op === "prepare_rest_request")
      return ++next;
    if (op === "send_rest_request") {
      const result = response(new URL(request.url), request.connection);
      if (result.body !== undefined)
        bodies.set(request.exchange, jsonBytes(result.body));
      return {
        status: result.status ?? 200,
        headers: [["content-type", "application/json"]],
        hasBody: result.body !== undefined,
      };
    }
    if (op === "read_rest_body") {
      const value = bodies.get(request.exchange);
      bodies.delete(request.exchange);
      return value ?? new ArrayBuffer(0);
    }
    if (op === "cancel_rest_request" || op === "close_rest_connection") {
      bodies.delete(request.exchange);
      return undefined;
    }
    throw Error(`Unexpected request: ${op}`);
  });
}

test("returns the signed in-channel and out-of-channel rows in server order and projects only mention fields", async () => {
  fixture(() => ({
    body: {
      users: [
        {
          id: inside,
          username: "zeta",
          first_name: "Zeta",
          last_name: "User",
          email: "hidden@example.test",
          last_picture_update: 1_700_000_000_000,
        },
        {
          id: remote,
          username: "alpha:remote",
          nickname: "Alias",
          remote_id: "s".repeat(26),
          props: { RemoteUsername: "alpha" },
        },
      ],
      out_of_channel: [{ id: outside, username: "other" }],
      agents: [{ id: "x".repeat(26), username: "agent" }],
    },
  }));
  const account = await openAccountRestConnection(base, viewer);
  const found = await account.readMentionPeople(team, channel, " я +& ");
  expect(found).toEqual({
    users: [
      {
        id: inside,
        username: "zeta",
        firstName: "Zeta",
        lastName: "User",
        nickname: "",
        remoteUsername: "",
        lastPictureUpdate: 1_700_000_000_000,
      },
      {
        id: remote,
        username: "alpha:remote",
        firstName: "",
        lastName: "",
        nickname: "Alias",
        remoteUsername: "alpha",
      },
    ],
    outOfChannel: [
      {
        id: outside,
        username: "other",
        firstName: "",
        lastName: "",
        nickname: "",
        remoteUsername: "",
      },
    ],
  });
  expect(teammateName(found.users[0], "full_name")).toBe("Zeta User");
  expect(teammateName(found.users[1], "nickname_full_name")).toBe("Alias");
  expect(teammateName(found.users[1], "username")).toBe("alpha");
  expect(ipc).toHaveBeenCalledWith("send_rest_request", {
    connection: account.rid,
    exchange: expect.any(Number),
    method: "GET",
    url: `${base}/api/v4/users/autocomplete?in_team=${team}&in_channel=${channel}&name=%20%D1%8F%20%2B%26%20&limit=25`,
    headers: [],
  });
  expect(ipc.mock.calls.map(([op]) => op)).toEqual([
    "open_rest_connection",
    "prepare_rest_request",
    "send_rest_request",
    "read_rest_body",
    "read_rest_body",
  ]);
});

test("preserves an empty prefix and a denied account cannot use a peer account's result", async () => {
  fixture((url, rid) => {
    expect(url.searchParams.get("name")).toBe("");
    return rid === 1
      ? { body: { users: [] } }
      : { status: 403, body: { message: "private channel" } };
  });
  const account = await openAccountRestConnection(base, viewer);
  const peer = await openAccountRestConnection(base, outside);
  await expect(account.readMentionPeople(team, channel, "")).resolves.toEqual({
    users: [],
    outOfChannel: [],
  });
  const error = await peer
    .readMentionPeople(team, channel, "")
    .catch((error) => error);
  expect(error).toBeInstanceOf(ResponseError);
  expect(error.response.status).toBe(403);
  expect(await error.response.json()).toEqual({ message: "private channel" });
  expect(
    ipc.mock.calls.filter(([command]) => command === "send_rest_request"),
  ).toHaveLength(2);
});

test.each([
  null,
  {},
  { users: null },
  { users: [], out_of_channel: null },
  { users: [], out_of_channel: {} },
  { users: [null] },
  { users: [{ id: inside }] },
  { users: [{ id: inside, username: "person @here" }] },
  { users: [{ id: inside, username: "person", first_name: 1 }] },
  { users: [], out_of_channel: [{ id: "invalid", username: "person" }] },
  {
    users: Array.from({ length: 26 }, () => ({
      id: inside,
      username: "person",
    })),
  },
])(
  "rejects a malformed response instead of returning a partial list (%j)",
  async (body) => {
    fixture(() => ({ body }));
    const account = await openAccountRestConnection(base, viewer);
    const error = await account
      .readMentionPeople(team, channel, "")
      .catch((error) => error);
    expect(error).toBeInstanceOf(TypeError);
    expect(error.cause).toBeUndefined();
    expect(
      ipc.mock.calls.filter(([op]) => op === "read_rest_body"),
    ).toHaveLength(2);
  },
);

test("rejects an invalid scope or a pre-cancelled request before native transport", async () => {
  fixture(() => ({ body: { users: [] } }));
  const account = await openAccountRestConnection(base, viewer);
  await expect(account.readMentionPeople("", channel, "")).rejects.toThrow(
    TypeError,
  );
  await expect(account.readMentionPeople(team, "", "")).rejects.toThrow(
    TypeError,
  );
  await expect(
    account.readMentionPeople(
      team,
      channel,
      "",
      AbortSignal.abort("cancelled by editor"),
    ),
  ).rejects.toBe("cancelled by editor");
  expect(ipc).toHaveBeenCalledTimes(1);
});

test.each(["headers", "body"] as const)(
  "restores the caller's cancellation reason if transport rejects while reading %s",
  async (phase) => {
    const stop = new AbortController();
    const reason = new Error("new mention prefix");
    const platformAbort = new Error("The operation was aborted.");
    platformAbort.name = "AbortError";
    let reach!: () => void;
    const reached = new Promise<void>((resolve) => {
      reach = resolve;
    });
    const api = new UsersApi(
      new Configuration({
        fetchApi: async (_input, init) => {
          const active = init?.signal;
          if (!active) throw Error("Fetch did not receive a signal");
          const waitForAbort = (reject: (error: unknown) => void) => {
            active.addEventListener("abort", () => reject(platformAbort), {
              once: true,
            });
            reach();
          };
          if (phase === "headers")
            return new Promise((_resolve, reject) => waitForAbort(reject));
          return new Response(
            new ReadableStream(
              {
                pull: (stream) => waitForAbort((error) => stream.error(error)),
              },
              { highWaterMark: 0 },
            ),
          );
        },
      }),
    );

    const reading = readMentionPeople(api, team, channel, "pro", stop.signal);
    const rejected = expect(reading).rejects.toBe(reason);
    await Promise.race([reached, rejected]);
    stop.abort(reason);
    await rejected;
  },
);

test("preserves non-abort transport and response-body failures", async () => {
  const network = new TypeError("network down");
  const api = new UsersApi(
    new Configuration({
      fetchApi: async () => {
        throw network;
      },
    }),
  );
  const signal = new AbortController().signal;
  const sending = readMentionPeople(api, team, channel, "", signal);
  await expect(sending).rejects.toBeInstanceOf(FetchError);
  await expect(sending).rejects.toHaveProperty("cause", network);

  const body = new TypeError("response interrupted");
  const interrupted = new UsersApi(
    new Configuration({
      fetchApi: async () =>
        new Response(
          new ReadableStream({ start: (stream) => stream.error(body) }),
        ),
    }),
  );
  await expect(
    readMentionPeople(interrupted, team, channel, "", signal),
  ).rejects.toBe(body);
});

describe.each([
  "readMentionPeople",
  "readSearchAuthors",
  "readSearchChannels",
] as const)("%s", (method) => {
  test.each(["cancel", "close"] as const)(
    "a late body cannot publish after %s",
    async (kind) => {
      const body =
        method === "readSearchChannels"
          ? []
          : { users: [{ id: inside, username: "late" }] };
      fixture(() => ({ body }));
      const implemented = ipc.getMockImplementation();
      let reachBody!: (exchange: number) => void;
      let releaseBody!: (body: ArrayBuffer) => void;
      const reachedBody = new Promise<number>((resolve) => {
        reachBody = resolve;
      });
      const heldBody = new Promise<ArrayBuffer>((resolve) => {
        releaseBody = resolve;
      });
      const account = await openAccountRestConnection(base, viewer);
      let hold = true;
      ipc.mockImplementation(async (command, args) => {
        if (command === "read_rest_body" && hold) {
          hold = false;
          reachBody((args as { exchange: number }).exchange);
          return heldBody;
        }
        return implemented?.(command, args);
      });
      const controller = new AbortController();
      const pending =
        method === "readMentionPeople"
          ? account.readMentionPeople(team, channel, "pro", controller.signal)
          : account[method](team, "pro", controller.signal);
      const rejected = expect(pending).rejects.toBe(
        kind === "cancel" ? "new prefix" : "cancelled",
      );
      const exchange = await reachedBody;
      if (kind === "close") await account.close();
      else controller.abort("new prefix");
      releaseBody(jsonBytes(body));
      await rejected;
      expect(ipc).toHaveBeenCalledWith("cancel_rest_request", {
        connection: account.rid,
        exchange,
      });
      if (kind === "cancel") await account.close();
    },
  );
});

test.each(["readSearchAuthors", "readSearchChannels"] as const)(
  "%s preserves the caller's abort reason while waiting for headers",
  async (method) => {
    fixture(() => ({ body: [] }));
    const implemented = ipc.getMockImplementation();
    expect.assert(implemented !== undefined);
    const account = await openAccountRestConnection(base, viewer);
    const controller = new AbortController();
    let exchange: number | undefined;
    ipc.mockImplementation(async (op, args) => {
      if (op === "send_rest_request") {
        exchange = (args as { exchange: number }).exchange;
        controller.abort();
      }
      return implemented(op, args);
    });
    try {
      const pending = account[method](team, "ze", controller.signal);
      const error = await pending.catch((cause: unknown) => cause);
      expect(controller.signal.reason).toMatchObject({ name: "AbortError" });
      expect(error).toBe(controller.signal.reason);
      expect(exchange).toBeDefined();
      expect(ipc).toHaveBeenCalledWith("cancel_rest_request", {
        connection: account.rid,
        exchange,
      });
    } finally {
      await account.close();
    }
  },
);

test("cancelling search with a mention refusal preserves its caller-owned body", async () => {
  fixture(() => ({ status: 403, body: { message: "private conversation" } }));
  const account = await openAccountRestConnection(base, viewer);
  try {
    const refusal = await account
      .readMentionPeople(team, channel, "a")
      .catch((error: unknown) => error);
    expect.assert(refusal instanceof ResponseError);
    const implemented = ipc.getMockImplementation();
    expect.assert(implemented !== undefined);
    const controller = new AbortController();
    ipc.mockImplementation(async (op, args) => {
      if (op === "send_rest_request") controller.abort(refusal);
      return implemented(op, args);
    });
    await expect(
      account.readSearchAuthors(team, "ze", controller.signal),
    ).rejects.toBe(refusal);
    await expect(refusal.response.json()).resolves.toEqual({
      message: "private conversation",
    });
  } finally {
    await account.close();
  }
});

test("searches members of the selected team and its joined conversations through their search routes", async () => {
  const calls: URL[] = [];
  const room = {
    id: channel,
    name: "releases",
    display_name: "Релизы",
    team_id: team,
    type: "P",
    delete_at: 0,
  };
  const dm = {
    ...room,
    id: outside,
    name: [viewer, inside].sort().join("__"),
    team_id: "",
    type: "D",
    display_name: "zeta",
  };
  const group = {
    ...room,
    id: inside,
    name: "group-conversation",
    team_id: "",
    type: "G",
    display_name: "zeta, beta",
  };
  fixture((url) => {
    calls.push(url);
    return {
      body: url.pathname.endsWith("/users/autocomplete")
        ? {
            users: "zeta".startsWith(url.searchParams.get("name") ?? "")
              ? [{ id: inside, username: "zeta" }]
              : [],
          }
        : [
            room,
            { ...room, id: remote, name: "release-notes", display_name: "" },
            dm,
            group,
          ],
    };
  });
  const account = await openAccountRestConnection(base, viewer);
  try {
    expect(
      (await account.readSearchAuthors(team, "")).map((p) => p.username),
    ).toEqual(["zeta"]);
    expect(
      (await account.readSearchAuthors(team, "ze")).map((p) => p.username),
    ).toEqual(["zeta"]);
    await expect(account.readSearchAuthors(team, "missing")).resolves.toEqual(
      [],
    );
    expect(
      (await account.readSearchChannels(team, "rel")).map((c) => [
        c.id,
        c.teamId,
        c.name,
        c.displayName,
      ]),
    ).toEqual([
      [channel, team, room.name, room.display_name],
      [remote, team, "release-notes", ""],
      [outside, "", dm.name, dm.display_name],
      [inside, "", group.name, group.display_name],
    ]);
    expect(
      calls.map((url) => [
        url.pathname.split("/api/v4/")[1],
        Object.fromEntries(url.searchParams),
      ]),
    ).toEqual([
      ["users/autocomplete", { in_team: team, name: "", limit: "25" }],
      ["users/autocomplete", { in_team: team, name: "ze", limit: "25" }],
      ["users/autocomplete", { in_team: team, name: "missing", limit: "25" }],
      [`teams/${team}/channels/search_autocomplete`, { name: "rel" }],
    ]);
    await expect(account.readSearchChannels(inside, "rel")).rejects.toThrow(
      "Unexpected team",
    );
    await expect(account.readSearchAuthors("", "zeta")).rejects.toThrow(
      "Invalid Mattermost search team",
    );
    await expect(
      account.readSearchChannels(team, "rel", AbortSignal.abort()),
    ).rejects.toThrow();
    expect(calls).toHaveLength(5);
  } finally {
    await account.close();
  }
});

test.each(["readSearchAuthors", "readSearchChannels"] as const)(
  "%s releases a refused native exchange before returning the status",
  async (method) => {
    fixture(() => ({ status: 403, body: { message: "Forbidden" } }));
    const account = await openAccountRestConnection(base, viewer);
    try {
      await expect(account[method](team, "refused")).rejects.toMatchObject({
        response: { status: 403 },
      });
      const sent = ipc.mock.calls.find(
        ([operation]) => operation === "send_rest_request",
      );
      expect.assert(sent !== undefined);
      expect(ipc).toHaveBeenCalledWith("cancel_rest_request", {
        connection: account.rid,
        exchange: (sent[1] as { exchange: number }).exchange,
      });
    } finally {
      await account.close();
    }
  },
);

test("checks empty, malformed and refused channel search responses through the signed account", async () => {
  const names: (string | null)[] = [];
  fixture((url) => {
    const name = url.searchParams.get("name");
    names.push(name);
    if (name === "") return { body: [] };
    if (name === "invalid")
      return {
        body: [
          {
            id: "broken",
            type: "P",
            team_id: team,
            name: "invalid",
            display_name: "Invalid",
            delete_at: 0,
          },
        ],
      };
    return { status: 403, body: { message: "Forbidden" } };
  });
  const account = await openAccountRestConnection(base, viewer);
  try {
    await expect(account.readSearchChannels(team, "")).resolves.toEqual([]);
    await expect(account.readSearchChannels(team, "invalid")).rejects.toThrow(
      "Invalid Mattermost channel identity",
    );
    await expect(
      account.readSearchChannels(team, "refused"),
    ).rejects.toMatchObject({ response: { status: 403 } });
    expect(names).toEqual(["", "invalid", "refused"]);
  } finally {
    await account.close();
  }
});

test("a signed autocomplete clear wins against a warm status, while an omitted field leaves it known", async () => {
  const previous = channelProfile({
    id: inside,
    username: "vera",
    updateAt: 10,
    props: { customStatus: JSON.stringify({ emoji: "eye", text: "On duty" }) },
  });
  let fields: Record<string, string> = {};
  fixture(() => ({
    body: {
      users: [{ id: inside, username: "vera", update_at: 11, props: fields }],
      out_of_channel: [],
    },
  }));
  const account = await openAccountRestConnection(base, viewer);
  const profiles = accountProfilesFor(account.lifetime);
  const read = profiles.begin([inside]);
  read.publish([inside], () => previous, "server");
  read.stop();
  const load = () => account.readMentionPeople(team, channel, "ve");
  try {
    const omitted = (await load()).users[0];
    expect(omitted.customStatus).toBeUndefined();
    expect(profiles.statusFor(omitted)?.text).toBe("On duty");
    fields = { customStatus: "" };
    const cleared = (await load()).users[0];
    expect(cleared.customStatus).toBeUndefined();
    expect(profiles.statusFor(cleared)).toBeNull();
    expect(profiles.statusFor(previous)).toBeNull();
    fields = {};
    expect(profiles.statusFor((await load()).users[0])).toBeNull();
  } finally {
    await account.close();
  }
});

test("keeps a clear delivered before the first signed autocomplete response mounts its result", async () => {
  let ready!: () => void;
  let deliver!: () => void;
  const bodyReady = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const deliverBody = new Promise<void>((resolve) => {
    deliver = resolve;
  });
  fixture(() => ({
    body: {
      users: [
        {
          id: inside,
          username: "vera",
          update_at: 10,
          props: {
            customStatus: JSON.stringify({ emoji: "eye", text: "On duty" }),
          },
        },
      ],
      out_of_channel: [],
    },
  }));
  const native = ipc.getMockImplementation();
  if (!native) throw Error("Missing signed autocomplete fixture");
  ipc.mockImplementation(async (op, args) => {
    if (op === "read_rest_body") {
      ready();
      await deliverBody;
    }
    return native(op, args);
  });
  const account = await openAccountRestConnection(base, viewer);
  const profiles = accountProfilesFor(account.lifetime);
  try {
    const request = account.readMentionPeople(team, channel, "ve");
    await bodyReady;
    profiles.observeStatus(inside, 11, null);
    deliver();
    const person = (await request).users[0];
    expect(person.customStatus).toBeUndefined();
    expect(profiles.statusFor(person)).toBeNull();
    profiles.observeStatus(inside, 12, {
      emoji: "house",
      text: "Remote",
      expiresAt: null,
    });
    expect(profiles.statusFor(person)?.text).toBe("Remote");
  } finally {
    await account.close();
  }
});

test("a people read held across a denial cannot republish its status after a grant", async () => {
  let arrived!: () => void;
  let release!: () => void;
  const bodyReady = new Promise<void>((resolve) => {
    arrived = resolve;
  });
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  fixture(() => ({
    body: {
      users: [
        {
          id: inside,
          username: "vera",
          update_at: 11,
          props: {
            customStatus: JSON.stringify({ emoji: "eye", text: "On duty" }),
          },
        },
      ],
      out_of_channel: [],
    },
  }));
  const native = ipc.getMockImplementation();
  if (!native) throw Error("Missing signed autocomplete fixture");
  ipc.mockImplementation(async (op, args) => {
    if (op === "read_rest_body") {
      arrived();
      await hold;
    }
    return native(op, args);
  });
  const account = await openAccountRestConnection(base, viewer);
  const profiles = accountProfilesFor(account.lifetime);
  const restored = {
    ...channelProfile({ id: inside, username: "vera", updateAt: 10 }),
    nameObservation: "13",
  };
  try {
    const request = account.readMentionPeople(team, channel, "ve");
    await bodyReady;
    const refusal = profiles.begin([inside]);
    refusal.observeVisibility({
      [inside]: { grantedThrough: "0", deniedThrough: "12" },
    });
    refusal.publish([inside], () => undefined, "exact");
    refusal.stop();
    profiles.observeStatus(inside, 12, {
      emoji: "eye",
      text: "During refusal",
      expiresAt: null,
    });
    const grant = profiles.begin([inside]);
    grant.observeVisibility({
      [inside]: { grantedThrough: "13", deniedThrough: "12" },
    });
    grant.publish([inside], () => restored, "exact");
    grant.stop();
    expect(profiles.statusFor(restored)).toBeNull();

    release();
    const {
      users: [person],
    } = await request;
    expect(person.customStatus).toBeUndefined();
    expect(profiles.statusFor(person)).toBeNull();
    expect(profiles.statusFor(restored)).toBeNull();

    const next = await account.readMentionPeople(team, channel, "ve");
    expect(profiles.statusFor(next.users[0])?.text).toBe("On duty");
  } finally {
    release();
    await account.close();
  }
});

test("a fresh autocomplete result rechecks status visibility after a refusal", async () => {
  const person = {
    id: inside,
    username: "vera",
    update_at: 11,
    props: { customStatus: JSON.stringify({ emoji: "eye", text: "On duty" }) },
  };
  let visible = false;
  const exact = vi.fn();
  fixture(({ pathname }) => {
    if (pathname.endsWith(`/users/${inside}`)) {
      exact();
      return visible ? { body: person } : { status: 403 };
    }
    return { body: { users: [person], out_of_channel: [] } };
  });
  const native = ipc.getMockImplementation();
  if (!native) throw Error("Missing signed profile fixture");
  let order = 11;
  ipc.mockImplementation(async (op, args) => {
    if (op === "begin_channel_profile_load") return ++order;
    if (op === "store_channel_profiles") {
      const { load, profiles } = args as {
        load: number;
        profiles: ReturnType<typeof channelProfile>[];
      };
      return {
        observation: String(load),
        profiles: profiles.map((profile) => ({
          ...profile,
          nameObservation: String(load),
        })),
        visibility: {
          [inside]: {
            grantedThrough: profiles.length ? String(load) : "0",
            deniedThrough: "12",
          },
        },
      };
    }
    return native(op, args);
  });
  const account = await openAccountRestConnection(base, viewer);
  const profiles = accountProfilesFor(account.lifetime);
  try {
    await expect(
      account.readConversationRecipient({ kind: "user-id", id: inside }),
    ).resolves.toBeNull();
    expect(profiles.refused(inside)).toBe(true);

    visible = true;
    const result = await account.readMentionPeople(team, channel, "ve");
    expect(exact).toHaveBeenCalledTimes(2);
    expect(result.users[0].customStatus).toBeUndefined();
    expect(profiles.refused(inside)).toBe(false);
    expect(profiles.statusFor(result.users[0])?.text).toBe("On duty");
  } finally {
    await account.close();
  }
});

test("keeps a deactivated author available to history search", async () => {
  fixture(() => ({
    body: { users: [{ id: inside, username: "former", delete_at: 7 }] },
  }));
  const account = await openAccountRestConnection(base, viewer);
  expect(await account.readSearchAuthors(team, "for")).toMatchObject([
    { id: inside, deleteAt: 7 },
  ]);
  await account.close();
});

test("keeps explicit activation time on a mention row", async () => {
  fixture(() => ({
    body: {
      users: [{ id: inside, username: "vera", delete_at: 0, update_at: 43 }],
    },
  }));
  const account = await openAccountRestConnection(base, viewer);
  try {
    const result = await account.readMentionPeople(team, channel, "ve");
    expect(result.users[0]).toMatchObject({ deleteAt: 0, updateAt: 43 });
  } finally {
    await account.close();
  }
});
