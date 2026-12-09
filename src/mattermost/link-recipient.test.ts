import { invoke } from "@tauri-apps/api/core";
import { afterEach, expect, test, vi } from "vitest";
import {
  Configuration,
  FetchError,
  ResponseError,
  UsersApi,
} from "../../vendor/mattermost/index.js";
import { accountProfilesFor } from "./account-profile-observations.ts";
import { channelProfile } from "./channel-profiles.ts";
import {
  type ConversationRecipientTarget,
  readConversationRecipient,
} from "./link-recipient.ts";
import {
  openAccountRestConnection,
  openNativeRestConnection,
} from "./native-rest.ts";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(invoke).mockReset();
});
const basePath = "https://example.test/work";
const id = "a".repeat(26);
const name = "alex:remote";
const email = "alex+dm?#%42@example.test";
const row = {
  id,
  username: name,
  email,
  remote_id: "r".repeat(26),
  props: { RemoteUsername: "alex" },
  delete_at: 2,
  timezone: { useAutomaticTimezone: "false", manualTimezone: "UTC" },
};
const known = channelProfile({ id, username: name });
const saved = () =>
  Promise.resolve({ usernames: { [name]: id }, profiles: { [id]: known } });
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function fixture(body: unknown = row, status = 200) {
  const fetchApi = vi.fn(
    async () => new Response(JSON.stringify(body), { status }),
  );
  return {
    users: new UsersApi(new Configuration({ basePath, fetchApi })),
    fetchApi,
  };
}
test.each([
  [{ kind: "user-id", id }, id],
  [{ kind: "username", name }, id],
  [{ kind: "email", email }, "email/alex%2Bdm%3F%23%2542%40example.test"],
] as const)(
  "one exact read for %o projects the same profile, including deactivation",
  async (target, suffix) => {
    const { users, fetchApi } = fixture();
    const local = vi.fn(saved);
    const result = await readConversationRecipient(users, target, local);
    expect(result).toMatchObject({
      id,
      username: name,
      remoteUsername: "alex",
      deleteAt: 2,
      timeZone: "UTC",
    });
    expect(result).not.toHaveProperty("email");
    expect(local).toHaveBeenCalledTimes(target.kind === "username" ? 1 : 0);
    expect(fetchApi.mock.calls).toHaveLength(1);
    expect(fetchApi).toHaveBeenCalledWith(
      `${basePath}/api/v4/users/${suffix}`,
      expect.objectContaining({ method: "GET" }),
    );
  },
);
test.each([403, 404, 401, 503])(
  "a %i completes the one selected route",
  async (status) => {
    const { users, fetchApi } = fixture({}, status);
    const pending = readConversationRecipient(
      users,
      { kind: "username", name: "alex" },
      saved,
    );
    if (status === 403 || status === 404)
      await expect(pending).resolves.toBeNull();
    else await expect(pending).rejects.toBeInstanceOf(ResponseError);
    expect(fetchApi).toHaveBeenCalledTimes(1);
    expect(fetchApi).toHaveBeenCalledWith(
      `${basePath}/api/v4/users/username/alex`,
      expect.anything(),
    );
  },
);
test.each([
  [{ kind: "user-id", id }, { ...row, id: "b".repeat(26) }, 200],
  [{ kind: "username", name }, { ...row, username: "renamed" }, 200],
  [{ kind: "username", name }, { ...row, id: "b".repeat(26) }, 200],
  [{ kind: "username", name: "alex" }, row, 200],
  [{ kind: "email", email }, { ...row, email: undefined }, 200],
  [{ kind: "email", email }, { ...row, email: "another@example.test" }, 200],
  [{ kind: "user-id", id }, { ...row, remote_id: "invalid" }, 200],
  [{ kind: "user-id", id }, null, 200],
  [{ kind: "user-id", id }, row, 201],
] as const)(
  "refuses mismatched or incomplete identity %o",
  async (target, body, status) => {
    const { users, fetchApi } = fixture(body, status);
    await expect(
      readConversationRecipient(users, target, saved),
    ).rejects.toBeInstanceOf(TypeError);
    expect(fetchApi).toHaveBeenCalledTimes(1);
  },
);
test("an inherited name is never a stored match", async () => {
  const { users, fetchApi } = fixture({ id, username: "constructor" });
  expect(
    (
      await readConversationRecipient(
        users,
        { kind: "username", name: "constructor" },
        saved,
      )
    )?.id,
  ).toBe(id);
  expect(fetchApi).toHaveBeenCalledWith(
    `${basePath}/api/v4/users/username/constructor`,
    expect.anything(),
  );
});
test("a malformed saved identity cannot start a lookup", async () => {
  const { users, fetchApi } = fixture();
  await expect(
    readConversationRecipient(users, { kind: "username", name }, async () => ({
      usernames: { [name]: id },
      profiles: { [id]: { ...known, username: "renamed" } },
    })),
  ).rejects.toThrow("Invalid saved recipient identity");
  expect(fetchApi).not.toHaveBeenCalled();
});
test("keeps the signed transport failure from the selected route", async () => {
  const failure = new TypeError("REST transport failed", { cause: "network" });
  const fetchApi = vi.fn(async () => {
    throw failure;
  });
  const users = new UsersApi(new Configuration({ basePath, fetchApi }));
  const result = readConversationRecipient(
    users,
    { kind: "username", name },
    saved,
  );
  const reason = await result.catch((error: unknown) => error);
  expect(reason).toBeInstanceOf(FetchError);
  expect(reason).toHaveProperty("cause", failure);
  expect(fetchApi).toHaveBeenCalledExactlyOnceWith(
    `${basePath}/api/v4/users/${id}`,
    expect.anything(),
  );
});
test.each([
  { kind: "username", name: ".." },
  { kind: "username", name: "a/b" },
  { kind: "email", email: "a@" },
  { kind: "email", email: "a@@example.test" },
  { kind: "user-id", id: "me" },
] satisfies ConversationRecipientTarget[])(
  "invalid input sends no requests: %o",
  async (target) => {
    const { users, fetchApi } = fixture();
    const store = vi.fn(saved);
    await expect(
      readConversationRecipient(users, target, store),
    ).rejects.toBeInstanceOf(TypeError);
    expect(fetchApi).not.toHaveBeenCalled();
    expect(store).not.toHaveBeenCalled();
  },
);
test("closing the signed connection supersedes a late SDK response", async () => {
  const ready = deferred<void>();
  const release = deferred<void>();
  const { users } = fixture();
  const wire = users.getUserRaw.bind(users);
  vi.spyOn(UsersApi.prototype, "getUserRaw").mockImplementation(
    async (...args) => {
      ready.resolve();
      await release.promise;
      return wire(...args);
    },
  );
  vi.mocked(invoke).mockResolvedValueOnce(123);
  const account = await openAccountRestConnection(basePath, id);
  const result = account.readConversationRecipient({ kind: "user-id", id });
  await ready.promise;
  await account.close();
  release.resolve();
  await expect(result).rejects.toBe("cancelled");
  const anonymous = await openNativeRestConnection(basePath);
  expect(anonymous).not.toHaveProperty("readConversationRecipient");
  await anonymous.close();
});

test("a visible profile reserves its observation before the exact GET and returns the version accepted by SQLite", async () => {
  const { users, fetchApi } = fixture({
    ...row,
    first_name: "Alex",
    email: "alex@example.org",
    roles: "system_user system_admin",
    remote_id: "z".repeat(26),
    props: { show_last_active: "false" },
    update_at: 10,
  });
  const wire = users.getUserRaw.bind(users);
  const getUser = vi
    .spyOn(UsersApi.prototype, "getUserRaw")
    .mockImplementation(wire);
  const ticket = deferred<number>();
  const store = deferred<unknown>();
  vi.mocked(invoke)
    .mockResolvedValueOnce(12)
    .mockImplementationOnce(() => ticket.promise)
    .mockImplementationOnce(() => store.promise);
  const account = await openAccountRestConnection(basePath, id);
  const pending = account.refreshVisiblePerson(id);
  expect(invoke).toHaveBeenLastCalledWith("begin_channel_profile_load", {
    rid: 12,
    exactId: id,
  });
  expect(getUser).not.toHaveBeenCalled();
  ticket.resolve(42);
  await vi.waitFor(() =>
    expect(invoke).toHaveBeenLastCalledWith("store_channel_profiles", {
      rid: 12,
      load: 42,
      profiles: [
        expect.objectContaining({
          id,
          firstName: "Alex",
          updateAt: 10,
        }),
      ],
    }),
  );
  const accepted = { ...known, updateAt: 10, nameObservation: "43" };
  expect(vi.mocked(invoke).mock.lastCall?.[1]).not.toHaveProperty(
    "profiles.0.cardDetails",
  );
  expect(vi.mocked(invoke).mock.lastCall?.[1]).not.toHaveProperty(
    "profiles.0.isRemote",
  );
  store.resolve({
    observation: "41",
    profiles: [accepted],
    visibility: { [id]: { grantedThrough: "43", deniedThrough: "0" } },
  });
  await expect(pending).resolves.toEqual({
    ...accepted,
    cardDetails: {
      email: "alex@example.org",
      systemAdmin: true,
      showLastActive: false,
    },
  });
  expect(fetchApi).toHaveBeenCalledExactlyOnceWith(
    `${basePath}/api/v4/users/${id}`,
    expect.objectContaining({ method: "GET" }),
  );
  expect(vi.mocked(invoke).mock.calls.map(([command]) => command)).toEqual([
    "open_rest_connection",
    "begin_channel_profile_load",
    "store_channel_profiles",
  ]);
});

test.each([403, 404] as const)(
  "an exact visible profile %s records only the requested identity as unavailable",
  async (status) => {
    const { users, fetchApi } = fixture({ id: "different-error" }, status);
    const wire = users.getUserRaw.bind(users);
    vi.spyOn(UsersApi.prototype, "getUserRaw").mockImplementation(wire);
    vi.mocked(invoke)
      .mockResolvedValueOnce(12)
      .mockResolvedValueOnce(42)
      .mockResolvedValueOnce({
        observation: "43",
        profiles: [],
        visibility: { [id]: { grantedThrough: "0", deniedThrough: "43" } },
      });
    const account = await openAccountRestConnection(basePath, id);
    await expect(account.refreshVisiblePerson(id)).resolves.toBeNull();
    expect(fetchApi).toHaveBeenCalledExactlyOnceWith(
      `${basePath}/api/v4/users/${id}`,
      expect.objectContaining({ method: "GET" }),
    );
    expect(vi.mocked(invoke).mock.calls.slice(1)).toEqual([
      ["begin_channel_profile_load", { rid: 12, exactId: id }],
      ["store_channel_profiles", { rid: 12, load: 42, profiles: [] }],
    ]);
  },
);

test.each([500, "wrong identity"] as const)(
  "an exact visible profile %s discards its observation without treating it as a denial",
  async (status) => {
    const { users, fetchApi } = fixture(
      { ...row, id: "b".repeat(26) },
      typeof status === "number" ? status : 200,
    );
    const wire = users.getUserRaw.bind(users);
    vi.spyOn(UsersApi.prototype, "getUserRaw").mockImplementation(wire);
    vi.mocked(invoke).mockResolvedValueOnce(12).mockResolvedValueOnce(42);
    const account = await openAccountRestConnection(basePath, id);
    await expect(account.refreshVisiblePerson(id)).rejects.toThrow(
      status === "wrong identity" ? TypeError : ResponseError,
    );
    expect(fetchApi).toHaveBeenCalledOnce();
    expect(vi.mocked(invoke).mock.calls.slice(1)).toEqual([
      ["begin_channel_profile_load", { rid: 12, exactId: id }],
      ["cancel_channel_profile_load", { rid: 12, load: 42 }],
    ]);
  },
);

test.each(["source closure", "account switch", "sign-out"] as const)(
  "%s before accepting the exact response prevents native profile publication",
  async (owner) => {
    const { users } = fixture();
    const wire = users.getUserRaw.bind(users);
    const response = deferred<void>();
    const reached = deferred<AbortSignal | null | undefined>();
    vi.spyOn(UsersApi.prototype, "getUserRaw").mockImplementation(
      async (target, options) => {
        reached.resolve(
          typeof options === "function" ? undefined : options?.signal,
        );
        await response.promise;
        return wire(target);
      },
    );
    vi.mocked(invoke).mockResolvedValueOnce(12).mockResolvedValueOnce(42);
    const account = await openAccountRestConnection(basePath, id);
    const source = new AbortController();
    const result = account.refreshVisiblePerson(id, source.signal);
    const active = await reached.promise;
    if (owner === "sign-out") {
      vi.mocked(invoke).mockResolvedValueOnce({ status: "signed_out" });
      await account.signOut();
    } else if (owner === "account switch") await account.close();
    else source.abort("source closed");
    expect(active?.aborted).toBe(true);
    response.resolve();
    await expect(result).rejects.toBe(
      owner === "source closure" ? "source closed" : "cancelled",
    );
    expect(vi.mocked(invoke).mock.calls.slice(1)).toEqual([
      ["begin_channel_profile_load", { rid: 12, exactId: id }],
      ...(owner === "source closure"
        ? []
        : [
            [
              owner === "sign-out"
                ? "sign_out_account"
                : "close_rest_connection",
              { rid: 12 },
            ],
          ]),
      ["cancel_channel_profile_load", { rid: 12, load: 42 }],
    ]);
  },
);
test("abort while the saved directory is loading does not start the server read", async () => {
  const { users, fetchApi } = fixture();
  const ready = deferred<Awaited<ReturnType<typeof saved>>>();
  const c = new AbortController();
  const result = readConversationRecipient(
    users,
    { kind: "username", name },
    () => ready.promise,
    c.signal,
  );
  c.abort("changed target");
  ready.resolve(await saved());
  await expect(result).rejects.toBe("changed target");
  expect(fetchApi).not.toHaveBeenCalled();
});
test("closing while checking the saved directory cannot start a request on the old connection", async () => {
  const directory = deferred<Awaited<ReturnType<typeof saved>>>();
  const wire = vi.spyOn(UsersApi.prototype, "getUserRaw");
  vi.mocked(invoke)
    .mockResolvedValueOnce(123)
    .mockImplementationOnce(() => directory.promise);
  const account = await openAccountRestConnection(basePath, id);
  const result = account.readConversationRecipient({ kind: "username", name });
  expect(invoke).toHaveBeenLastCalledWith("read_saved_profiles", {
    rid: 123,
    query: { ids: [], usernames: [name] },
  });
  await account.close();
  directory.resolve(await saved());
  await expect(result).rejects.toBe("cancelled");
  expect(wire).not.toHaveBeenCalled();
});
test.each(["close", "abort"] as const)(
  "%s during SDK preparation cancels a resolved saved recipient before native prepare",
  async (action) => {
    const ready = deferred<void>();
    const release = deferred<void>();
    const original = UsersApi.prototype.getUserRaw;
    const getById = vi
      .spyOn(UsersApi.prototype, "getUserRaw")
      .mockImplementation(function (this: UsersApi, request, options) {
        return original.call(this, request, async (context) => {
          ready.resolve();
          await release.promise;
          return typeof options === "function"
            ? options(context)
            : (options ?? {});
        });
      });
    let closed = false;
    const ipc = vi.mocked(invoke);
    ipc.mockImplementation(async (command) => {
      switch (command) {
        case "open_rest_connection":
          return 123;
        case "read_saved_profiles":
          return saved();
        case "begin_channel_profile_load":
          return 42;
        case "cancel_channel_profile_load":
          return;
        case "close_rest_connection":
          closed = true;
          return;
        case "prepare_rest_request":
          if (closed) throw "unknown_connection";
          break;
      }
      throw Error(`Unexpected native command: ${command}`);
    });
    const account = await openAccountRestConnection(basePath, id);
    const controller = new AbortController();
    const reason = new Error("changed target");
    const result = account.readConversationRecipient(
      { kind: "username", name },
      controller.signal,
    );
    await ready.promise;
    expect(getById).toHaveBeenCalledExactlyOnceWith(
      { userId: id },
      expect.anything(),
    );
    if (action === "close") await account.close();
    else controller.abort(reason);
    release.resolve();
    await expect(result).rejects.toBe(
      action === "close" ? "cancelled" : reason,
    );
    expect(ipc.mock.calls.map(([command]) => command)).toEqual([
      "open_rest_connection",
      "read_saved_profiles",
      "begin_channel_profile_load",
      ...(action === "close" ? ["close_rest_connection"] : []),
      "cancel_channel_profile_load",
    ]);
    if (action === "abort") await account.close();
  },
);

test.each(["user-id", "username"] as const)(
  "a direct-conversation link resolved by %s durably records the exact refusal",
  async (kind) => {
    const { users, fetchApi } = fixture({}, 403);
    const wire = users.getUserRaw.bind(users);
    vi.spyOn(UsersApi.prototype, "getUserRaw").mockImplementation(wire);
    const native = vi.mocked(invoke);
    native.mockResolvedValueOnce(12);
    if (kind === "username") native.mockResolvedValueOnce(await saved());
    native.mockResolvedValueOnce(42).mockResolvedValueOnce({
      observation: "43",
      ownershipRevision: "44",
      nameClaims: { [name]: null },
      profiles: [],
      visibility: { [id]: { grantedThrough: "41", deniedThrough: "43" } },
    });
    const account = await openAccountRestConnection(basePath, id);
    const authors = accountProfilesFor(account.lifetime);
    const mentions = new Set([name]);
    authors.pinMentionNames({}, mentions);
    const selected = authors.selectMentionOwners(mentions);
    expect(selected().has(name)).toBe(false);
    await expect(
      account.readConversationRecipient(
        kind === "user-id" ? { kind, id } : { kind, name },
      ),
    ).resolves.toBeNull();
    expect(selected().get(name)).toMatchObject({
      profile: null,
      blocksGroup: true,
    });
    expect(fetchApi).toHaveBeenCalledExactlyOnceWith(
      `${basePath}/api/v4/users/${id}`,
      expect.objectContaining({ method: "GET" }),
    );
    expect(native.mock.calls.slice(1)).toEqual([
      ...(kind === "username"
        ? [
            [
              "read_saved_profiles",
              { rid: 12, query: { ids: [], usernames: [name] } },
            ],
          ]
        : []),
      ["begin_channel_profile_load", { rid: 12, exactId: id }],
      ["store_channel_profiles", { rid: 12, load: 42, profiles: [] }],
    ]);
  },
);
