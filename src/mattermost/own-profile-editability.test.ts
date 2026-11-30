import { invoke } from "@tauri-apps/api/core";
import { beforeEach, expect, test, vi } from "vitest";
import { Configuration, ResponseError } from "../../vendor/mattermost/index.js";
import { openAccountRestConnection } from "./native-rest.ts";
import {
  ownProfilePolicy,
  prepareOwnProfileEditability,
} from "./own-profile-editability.ts";
import { loadWorkspaceConfiguration } from "./workspace-server.ts";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const ipc = vi.mocked(invoke);
beforeEach(() => {
  ipc.mockReset();
});

const basePath = "https://chat.example.test/mm";
const owner = "a".repeat(26);
const peer = "b".repeat(26);
const fields = {
  firstName: "",
  lastName: "Verne",
  nickname: "river",
  position: "Engineer",
};
const wire = {
  id: owner,
  username: "vera",
  auth_service: "",
  roles: "system_user",
  first_name: fields.firstName,
  last_name: fields.lastName,
  nickname: fields.nickname,
  position: fields.position,
  email: "unused@fixture.test",
};
const identity = { username: wire.username, authService: wire.auth_service };
const allEditable = {
  firstName: "editable",
  lastName: "editable",
  nickname: "editable",
  position: "editable",
};
const allPending = {
  firstName: "unconfirmed",
  lastName: "unconfirmed",
  nickname: "unconfirmed",
  position: "unconfirmed",
};
const noMapping = {
  LdapFirstNameAttributeSet: "false",
  LdapLastNameAttributeSet: "false",
  LdapNicknameAttributeSet: "false",
  LdapPositionAttributeSet: "false",
  SamlFirstNameAttributeSet: "false",
  SamlLastNameAttributeSet: "false",
  SamlNicknameAttributeSet: "false",
  SamlPositionAttributeSet: "false",
};
const licensed = { IsLicensed: "true", LDAP: "true", SAML: "true" };

type SignedRequest = { connection: number; path: string; method: string };

function nativeFixture(
  send: (
    request: SignedRequest,
  ) =>
    | { value: unknown; status?: number }
    | Promise<{ value: unknown; status?: number }>,
) {
  let sequence = 0;
  let connection = 0;
  const bodies = new Map<number, ArrayBuffer>();
  const calls: SignedRequest[] = [];
  ipc.mockImplementation(async (command, input) => {
    const args = input as Record<string, unknown> | undefined;
    switch (command) {
      case "open_rest_connection":
        expect(args?.basePath).toBe(basePath);
        expect([owner, peer]).toContain(args?.userId);
        return ++connection;
      case "begin_workspace_policy_load":
      case "prepare_rest_request":
        return ++sequence;
      case "store_workspace_policy":
        expect(args?.server).not.toHaveProperty("ownProfilePolicy");
        return "sameInstallation";
      case "send_rest_request": {
        const url = String(args?.url);
        expect(url.startsWith(`${basePath}/api/v4/`)).toBe(true);
        const request = {
          connection: Number(args?.connection),
          path: url.slice(basePath.length),
          method: String(args?.method),
        };
        calls.push(request);
        const { value, status = 200 } = await send(request);
        const bytes = new TextEncoder().encode(JSON.stringify(value));
        const body = new ArrayBuffer(bytes.length);
        new Uint8Array(body).set(bytes);
        bodies.set(Number(args?.exchange), body);
        return { status, headers: [], hasBody: true };
      }
      case "read_rest_body": {
        const exchange = Number(args?.exchange);
        const body = bodies.get(exchange);
        bodies.delete(exchange);
        return body ?? new ArrayBuffer(0);
      }
      case "close_rest_connection":
      case "cancel_rest_request":
      case "cancel_workspace_policy_load":
        return undefined;
      default:
        throw Error(`Unexpected IPC ${command}`);
    }
  });
  return calls;
}

function signedFixture(
  user: Record<string, unknown>,
  roles: Record<string, unknown>[] = [],
) {
  const fetchApi = vi.fn<typeof fetch>(async (input, init) => {
    if (input === `${basePath}/api/v4/users/me`) {
      expect(init?.method).toBe("GET");
      return Response.json(user);
    }
    if (input === `${basePath}/api/v4/roles/names`) {
      expect(init?.method).toBe("POST");
      expect(JSON.parse(String(init?.body))).toEqual(
        Array.from(new Set(String(user.roles).split(" ").filter(Boolean))),
      );
      return Response.json(roles.map((role) => ({ delete_at: 0, ...role })));
    }
    throw Error(`Unexpected URL ${input}`);
  });
  return { config: new Configuration({ basePath, fetchApi }), fetchApi };
}

async function loadOwnProfileEditability(
  ...args: Parameters<typeof prepareOwnProfileEditability>
) {
  const project = await prepareOwnProfileEditability(...args);
  return project(args[2]());
}

test("only a confirmed older contract or explicit effective policy determines absence", async () => {
  const old = ownProfilePolicy({ ...noMapping, Version: "10.10.1" }, {});
  expect(old.mailLock).toBe("none");
  expect(ownProfilePolicy({ Version: "10.10.1" }, {}).mailLock).toBeNull();
  expect(
    ownProfilePolicy({ ...noMapping, Version: "12.1.0" }, {}).mailLock,
  ).toBeNull();
  expect(
    ownProfilePolicy(
      { ...noMapping, Version: "10.10.1", LdapPositionAttributeSet: false },
      {},
    ).mailLock,
  ).toBeNull();

  const { config, fetchApi } = signedFixture(wire);
  await expect(
    loadOwnProfileEditability(config, owner, () => old),
  ).resolves.toEqual({
    id: owner,
    ...identity,
    values: fields,
    editability: allEditable,
  });
  await expect(
    loadOwnProfileEditability(config, owner, () => undefined),
  ).resolves.toEqual({
    id: owner,
    ...identity,
    values: fields,
    editability: allPending,
  });
  await expect(
    loadOwnProfileEditability(config, owner, () =>
      ownProfilePolicy(
        { LockProfileFieldsForEmailUsers: "none" },
        { IsLicensed: "false" },
      ),
    ),
  ).resolves.toMatchObject({ editability: allEditable });
  expect(fetchApi).toHaveBeenCalledTimes(3);
});

test.each(["gitlab", "google", "office365", "openid"])(
  "%s owns names independently of the email policy and role grants",
  async (service) => {
    const { config, fetchApi } = signedFixture({
      ...wire,
      auth_service: service,
    });
    const policy = ownProfilePolicy(
      { LockProfileFieldsForEmailUsers: "all" },
      licensed,
    );
    await expect(
      loadOwnProfileEditability(config, owner, () => policy),
    ).resolves.toMatchObject({
      values: fields,
      editability: {
        ...allEditable,
        firstName: "provider",
        lastName: "provider",
      },
    });
    expect(fetchApi).toHaveBeenCalledOnce();
  },
);

test("individual LDAP/SAML mappings, masked attributes and hidden LDAP sync stay distinct", async () => {
  const config = {
    ...noMapping,
    LdapFirstNameAttributeSet: "true",
    LdapPositionAttributeSet: "true",
    SamlFirstNameAttributeSet: "true",
    SamlNicknameAttributeSet: "true",
  };
  const read = (service: string, policy: ReturnType<typeof ownProfilePolicy>) =>
    loadOwnProfileEditability(
      signedFixture({ ...wire, auth_service: service }).config,
      owner,
      () => policy,
    );
  await expect(
    read("ldap", ownProfilePolicy(config, licensed)),
  ).resolves.toMatchObject({
    editability: {
      ...allEditable,
      firstName: "provider",
      position: "provider",
    },
  });
  await expect(
    read("saml", ownProfilePolicy(config, licensed)),
  ).resolves.toMatchObject({
    editability: {
      ...allEditable,
      firstName: "provider",
      nickname: "indeterminate",
      position: "indeterminate",
    },
  });
  await expect(
    read("saml", ownProfilePolicy(config, { SAML: "true", LDAP: "false" })),
  ).resolves.toMatchObject({
    editability: {
      firstName: "provider",
      lastName: "indeterminate",
      nickname: "indeterminate",
      position: "indeterminate",
    },
  });
  await expect(
    read(
      "ldap",
      ownProfilePolicy(
        { ...config, LdapLastNameAttributeSet: undefined },
        licensed,
      ),
    ),
  ).resolves.toMatchObject({
    editability: {
      ...allEditable,
      firstName: "provider",
      lastName: "unconfirmed",
      position: "provider",
    },
  });
});

test.each([
  ["name_and_username", false, { ...allEditable, lastName: "administrator" }],
  [
    "all",
    false,
    {
      firstName: "editable",
      lastName: "administrator",
      nickname: "administrator",
      position: "administrator",
    },
  ],
  ["all", true, allEditable],
] as const)(
  "policy %s with permission %s",
  async (lock, authorized, editability) => {
    const roles = [
      { name: "system_user", permissions: [] },
      {
        name: "custom_operator",
        permissions: authorized ? ["edit_other_users"] : ["manage_system"],
      },
    ];
    const { config, fetchApi } = signedFixture(
      { ...wire, roles: "system_user custom_operator" },
      roles,
    );
    await expect(
      loadOwnProfileEditability(config, owner, () =>
        ownProfilePolicy(
          {
            LockProfileFieldsForEmailUsers: lock,
          },
          licensed,
        ),
      ),
    ).resolves.toEqual({ id: owner, ...identity, values: fields, editability });
    expect(fetchApi).toHaveBeenCalledTimes(2);
  },
);

test("an absent name is not a reported empty name, and a missing role does not prove a restriction", async () => {
  const { config } = signedFixture({ ...wire, first_name: undefined }, []);
  await expect(
    loadOwnProfileEditability(config, owner, () =>
      ownProfilePolicy(
        {
          LockProfileFieldsForEmailUsers: "all",
        },
        licensed,
      ),
    ),
  ).resolves.toMatchObject({
    values: { ...fields, firstName: null },
    editability: allPending,
  });
  const { config: exact } = signedFixture({ ...wire, first_name: undefined }, [
    { name: "system_user", permissions: [] },
  ]);
  await expect(
    loadOwnProfileEditability(exact, owner, () =>
      ownProfilePolicy(
        {
          LockProfileFieldsForEmailUsers: "all",
        },
        licensed,
      ),
    ),
  ).resolves.toMatchObject({
    editability: {
      firstName: "unconfirmed",
      lastName: "administrator",
      nickname: "administrator",
      position: "administrator",
    },
  });
});

test("the existing configuration read ignores incomplete 206 for profile rights", async () => {
  const fetchApi = vi.fn<typeof fetch>(async (input) =>
    String(input).includes("/config/")
      ? Response.json({ ...noMapping, Version: "10.10.1" }, { status: 206 })
      : Response.json({ IsLicensed: "false" }),
  );
  const result = await loadWorkspaceConfiguration(
    new Configuration({ basePath, fetchApi }),
  );
  expect(result.ownProfilePolicy).toBeUndefined();
  expect(fetchApi).toHaveBeenCalledTimes(2);
});

test.each([
  [0, "editable"],
  [1710000000000, "administrator"],
  [undefined, "unconfirmed"],
] as const)(
  "a role granting edit_other_users with delete_at=%s gives %s",
  async (deleteAt, decision) => {
    const { config } = signedFixture({ ...wire, roles: "operator" }, [
      {
        name: "operator",
        permissions: ["edit_other_users"],
        delete_at: deleteAt,
      },
    ]);
    const policy = ownProfilePolicy(
      { LockProfileFieldsForEmailUsers: "all" },
      licensed,
    );
    await expect(
      loadOwnProfileEditability(config, owner, () => policy),
    ).resolves.toMatchObject({
      editability: {
        firstName: "editable",
        lastName: decision,
        nickname: decision,
        position: decision,
      },
    });
  },
);

test("a mismatched owner is refused before reading roles, and a cancelled read keeps its reason", async () => {
  const { config, fetchApi } = signedFixture({ ...wire, id: peer });
  const policy = ownProfilePolicy(
    { LockProfileFieldsForEmailUsers: "all" },
    licensed,
  );
  await expect(
    loadOwnProfileEditability(config, owner, () => policy),
  ).rejects.toThrow("identity");
  const cancelled = AbortSignal.abort(Error("closed editor"));
  await expect(
    loadOwnProfileEditability(config, owner, () => policy, cancelled),
  ).rejects.toBe(cancelled.reason);
  expect(fetchApi).toHaveBeenCalledOnce();
});

test("signed profile reads reuse the normal policy load and keep two account connections separate", async () => {
  let lock = "all";
  const role = { name: "system_user", permissions: [], delete_at: 0 };
  const conflict = "api.user.patch_user.profile_field_locked.app_error";
  const requests = nativeFixture(({ connection, path, method }) => {
    switch (path) {
      case "/api/v4/config/client?format=old":
        return { value: { LockProfileFieldsForEmailUsers: lock } };
      case "/api/v4/license/client?format=old":
        return { value: licensed };
      case "/api/v4/users/me":
        return {
          value:
            connection === 1
              ? wire
              : { ...wire, id: peer, nickname: "neighbor" },
        };
      case "/api/v4/roles/names":
        expect(method).toBe("POST");
        return {
          value: [
            connection === 1
              ? role
              : { ...role, permissions: ["edit_other_users"] },
          ],
        };
      case "/api/v4/users/me/patch":
        expect(method).toBe("PUT");
        return { status: 409, value: { id: conflict, status_code: 409 } };
      default:
        throw Error(`Unexpected signed path ${path}`);
    }
  });
  const first = await openAccountRestConnection(basePath, owner);
  const second = await openAccountRestConnection(basePath, peer);
  try {
    await expect(first.readOwnProfileEditability()).resolves.toEqual({
      id: owner,
      ...identity,
      values: fields,
      editability: allPending,
    });
    await expect(first.refreshWorkspaceServerPolicy()).resolves.toBe(true);
    await expect(first.readOwnProfileEditability()).resolves.toMatchObject({
      editability: {
        firstName: "editable",
        lastName: "administrator",
        nickname: "administrator",
        position: "administrator",
      },
    });
    await expect(second.readOwnProfileEditability()).resolves.toEqual({
      id: peer,
      ...identity,
      values: { ...fields, nickname: "neighbor" },
      editability: allPending,
    });
    await expect(second.refreshWorkspaceServerPolicy()).resolves.toBe(true);
    await expect(second.readOwnProfileEditability()).resolves.toMatchObject({
      editability: allEditable,
    });
    expect(
      requests
        .filter(({ path }) => path.includes("/config/"))
        .map(({ connection }) => connection),
    ).toEqual([1, 2]);
    expect(
      requests
        .filter(({ path }) => path.includes("/license/"))
        .map(({ connection }) => connection),
    ).toEqual([1, 2]);
    expect(
      requests
        .filter(({ path }) => path.endsWith("/roles/names"))
        .map(({ connection }) => connection),
    ).toEqual([1, 2]);
    expect(
      requests.filter(({ path }) => path === "/api/v4/users/me"),
    ).toHaveLength(4);
    expect(requests.some(({ method }) => method === "PUT")).toBe(false);

    lock = "none";
    await first.refreshWorkspaceServerPolicy();
    await expect(first.readOwnProfileEditability()).resolves.toMatchObject({
      editability: allEditable,
    });
    lock = "all";
    const refusal = await first
      .patchOwnProfileFields({ nickname: "Changed" })
      .catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(ResponseError);
    if (!(refusal instanceof ResponseError)) throw refusal;
    expect(refusal.response.status).toBe(409);
    await expect(refusal.response.json()).resolves.toMatchObject({
      id: conflict,
    });
    expect(requests.filter(({ method }) => method === "PUT")).toEqual([
      { connection: 1, method: "PUT", path: "/api/v4/users/me/patch" },
    ]);
    await first.refreshWorkspaceServerPolicy();
    await expect(first.readOwnProfileEditability()).resolves.toMatchObject({
      values: fields,
      editability: { nickname: "administrator" },
    });
  } finally {
    await Promise.all([first.close(), second.close()]);
  }
});

test("a delayed old profile response after closing the account cannot confirm a replacement login", async () => {
  let finish!: (value: { value: unknown }) => void;
  const late = new Promise<{ value: unknown }>((resolve) => {
    finish = resolve;
  });
  const requests = nativeFixture(({ connection, path }) => {
    if (path === "/api/v4/config/client?format=old")
      return { value: { LockProfileFieldsForEmailUsers: "none" } };
    if (path === "/api/v4/license/client?format=old")
      return { value: { IsLicensed: "false" } };
    if (path === "/api/v4/users/me")
      return connection === 1
        ? late
        : { value: { ...wire, auth_service: "gitlab" } };
    throw Error(`Unexpected request ${path}`);
  });
  const old = await openAccountRestConnection(basePath, owner);
  await old.refreshWorkspaceServerPolicy();
  const pending = old
    .readOwnProfileEditability()
    .catch((error: unknown) => error);
  await vi.waitFor(() =>
    expect(requests.at(-1)?.path).toBe("/api/v4/users/me"),
  );
  await old.close();
  const current = await openAccountRestConnection(basePath, owner);
  try {
    expect(await pending).toBe("cancelled");
    await expect(current.readOwnProfileEditability()).resolves.toMatchObject({
      editability: {
        ...allEditable,
        firstName: "provider",
        lastName: "provider",
      },
    });
    expect(ipc).toHaveBeenCalledWith(
      "cancel_rest_request",
      expect.objectContaining({ connection: 1 }),
    );
  } finally {
    finish({ value: wire });
    await current.close();
  }
});

test("pending and out-of-order policy refreshes cannot expose previously editable fields", async () => {
  let count = 0;
  let deliver!: (result: { value: unknown }) => void;
  const held = new Promise<{ value: unknown }>((resolve) => {
    deliver = resolve;
  });
  nativeFixture(({ path }) => {
    switch (path) {
      case "/api/v4/config/client?format=old":
        count++;
        if (count === 2) return held;
        return {
          value: {
            LockProfileFieldsForEmailUsers: count === 1 ? "none" : "all",
          },
        };
      case "/api/v4/license/client?format=old":
        return { value: licensed };
      case "/api/v4/users/me":
        return { value: wire };
      case "/api/v4/roles/names":
        return {
          value: [{ name: "system_user", permissions: [], delete_at: 0 }],
        };
      default:
        throw Error(`Unexpected request ${path}`);
    }
  });
  const account = await openAccountRestConnection(basePath, owner);
  try {
    await account.refreshWorkspaceServerPolicy();
    await expect(account.readOwnProfileEditability()).resolves.toMatchObject({
      editability: allEditable,
    });
    const old = account.refreshWorkspaceServerPolicy();
    await vi.waitFor(() => expect(count).toBe(2));
    await expect(account.readOwnProfileEditability()).resolves.toMatchObject({
      values: fields,
      editability: allPending,
    });
    await account.refreshWorkspaceServerPolicy();
    deliver({ value: { LockProfileFieldsForEmailUsers: "none" } });
    await old;
    await expect(account.readOwnProfileEditability()).resolves.toMatchObject({
      editability: {
        firstName: "editable",
        lastName: "administrator",
        nickname: "administrator",
        position: "administrator",
      },
    });
  } finally {
    deliver({ value: {} });
    await account.close();
  }
});

test("a cold account that cannot read its own profile reports the transport failure", async () => {
  const requests = nativeFixture(({ path }) => {
    expect(path).toBe("/api/v4/users/me");
    throw "network";
  });
  const account = await openAccountRestConnection(basePath, owner);
  try {
    await expect(account.readOwnProfileEditability()).rejects.toMatchObject({
      cause: { cause: "network" },
    });
    expect(requests).toEqual([
      { connection: 1, method: "GET", path: "/api/v4/users/me" },
    ]);
  } finally {
    await account.close();
  }
});

test.each([undefined, null, ""])(
  "a signed read distinguishes a name of %s from the other confirmed empty name",
  async (lastName) => {
    const requests = nativeFixture(({ path }) => {
      switch (path) {
        case "/api/v4/config/client?format=old":
          return {
            value: { LockProfileFieldsForEmailUsers: "name_and_username" },
          };
        case "/api/v4/license/client?format=old":
          return { value: licensed };
        case "/api/v4/users/me":
          return { value: { ...wire, first_name: "", last_name: lastName } };
        case "/api/v4/roles/names":
          return {
            value: [
              {
                name: "system_user",
                permissions: ["edit_other_users"],
                delete_at: 0,
              },
            ],
          };
        default:
          throw Error(`Unexpected request ${path}`);
      }
    });
    const account = await openAccountRestConnection(basePath, owner);
    try {
      await account.refreshWorkspaceServerPolicy();
      await expect(account.readOwnProfileEditability()).resolves.toMatchObject({
        values: { ...fields, lastName: lastName ?? null },
        editability: allEditable,
      });
      expect(
        requests.slice(2).map(({ method, path }) => `${method} ${path}`),
      ).toEqual(
        lastName === ""
          ? ["GET /api/v4/users/me"]
          : ["GET /api/v4/users/me", "POST /api/v4/roles/names"],
      );
    } finally {
      await account.close();
    }
  },
);

test("a policy refresh started while delivering a signed profile read is reflected in its decisions", async () => {
  const configPath = "/api/v4/config/client?format=old";
  const userPath = "/api/v4/users/me";
  let deliver!: (response: { value: unknown }) => void;
  const held = new Promise<{ value: unknown }>((resolve) => {
    deliver = resolve;
  });
  let loads = 0;
  const requests = nativeFixture(({ path }) => {
    switch (path) {
      case configPath:
        return ++loads === 1
          ? { value: { LockProfileFieldsForEmailUsers: "none" } }
          : held;
      case "/api/v4/license/client?format=old":
        return { value: licensed };
      case userPath:
        return { value: wire };
      case "/api/v4/roles/names":
        return {
          value: [{ name: "system_user", permissions: [], delete_at: 0 }],
        };
      default:
        throw Error(`Unexpected request ${path}`);
    }
  });
  const account = await openAccountRestConnection(basePath, owner);
  let refresh: Promise<boolean> | undefined;
  const newPolicy = { value: { LockProfileFieldsForEmailUsers: "all" } };
  try {
    await account.refreshWorkspaceServerPolicy();
    const dispatch = ipc.getMockImplementation();
    if (!dispatch) throw Error("Expected a signed IPC fixture.");
    let profileEof = false;
    ipc.mockImplementation(async (command, ...args) => {
      const response = await dispatch(command, ...args);
      if (
        !profileEof &&
        command === "read_rest_body" &&
        response instanceof ArrayBuffer &&
        response.byteLength === 0
      ) {
        profileEof = true;
        // Start a separate policy load after this response has been decoded.
        // Its server response stays held while the public profile call completes.
        function startRefresh(remaining: number) {
          if (remaining > 0) queueMicrotask(() => startRefresh(remaining - 1));
          else refresh = account.refreshWorkspaceServerPolicy();
        }
        queueMicrotask(() => startRefresh(4));
      }
      return response;
    });

    const result = await account.readOwnProfileEditability();
    expect(refresh).toBeDefined();
    expect(result).toEqual({
      id: owner,
      ...identity,
      values: fields,
      editability: allPending,
    });
    expect(requests.filter(({ path }) => path === userPath)).toHaveLength(1);
    expect(requests.some(({ path }) => path === "/api/v4/roles/names")).toBe(
      false,
    );

    deliver(newPolicy);
    await expect(refresh).resolves.toBe(true);
    await expect(account.readOwnProfileEditability()).resolves.toMatchObject({
      editability: {
        firstName: "editable",
        lastName: "administrator",
        nickname: "administrator",
        position: "administrator",
      },
    });
  } finally {
    deliver(newPolicy);
    await Promise.allSettled([refresh]);
    await account.close();
  }
});

test.each([undefined, null, "", " "])(
  "a signed own profile with username %s makes no inferred claim about its login",
  async (username) => {
    const { config, fetchApi } = signedFixture({
      ...wire,
      username,
      auth_service: "gitlab",
    });
    const profile = await loadOwnProfileEditability(
      config,
      owner,
      () => undefined,
    );
    expect(profile).toMatchObject({
      username: null,
      authService: "gitlab",
      values: fields,
    });
    expect(fetchApi).toHaveBeenCalledOnce();
  },
);
