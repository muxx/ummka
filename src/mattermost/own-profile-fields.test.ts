import { invoke } from "@tauri-apps/api/core";
import { beforeEach, expect, test, vi } from "vitest";
import {
  Configuration,
  type PatchUserRequest,
  ResponseError,
} from "../../vendor/mattermost/index.js";
import { openAccountRestConnection } from "./native-rest.ts";
import { patchOwnProfileFields } from "./own-profile-fields.ts";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const ipc = vi.mocked(invoke);
beforeEach(() => {
  ipc.mockReset();
});

const basePath = "https://chat.example.test/mm";
const userId = "u".repeat(26);
const url = `${basePath}/api/v4/users/me/patch`;
const profile = {
  id: userId,
  username: "owner",
  first_name: "Алёна",
  last_name: "Северова",
  nickname: "",
  position: "Инженер",
};
const change = { firstName: "Алёна", nickname: "" };
const providerConflict =
  "api.user.patch_user.login_provider_attribute_set.app_error";

test("account patch sends only changed fields through the normal signed connection", async () => {
  const bytes = new TextEncoder().encode(JSON.stringify(profile));
  let body = new ArrayBuffer(bytes.length);
  new Uint8Array(body).set(bytes);
  ipc.mockImplementation(async (command, args) => {
    switch (command) {
      case "open_rest_connection":
        expect(args).toEqual({ basePath, userId });
        return 17;
      case "prepare_rest_request":
        expect(args).toEqual({ connection: 17 });
        return 21;
      case "send_rest_request":
        expect(args).toMatchObject({
          connection: 17,
          exchange: 21,
          url,
          method: "PUT",
          body: JSON.stringify({ first_name: "Алёна", nickname: "" }),
        });
        return { status: 200, headers: [], hasBody: true };
      case "read_rest_body": {
        expect(args).toEqual({ connection: 17, exchange: 21 });
        const chunk = body;
        body = new ArrayBuffer(0);
        return chunk;
      }
      case "close_rest_connection":
        return undefined;
      default:
        throw Error(`Unexpected IPC command ${command}`);
    }
  });
  const account = await openAccountRestConnection(basePath, userId);
  try {
    await expect(
      account.patchOwnProfileFields({ ...change, position: undefined }),
    ).resolves.toMatchObject({
      id: userId,
      values: {
        ...change,
        lastName: "Северова",
        position: "Инженер",
      },
    });
  } finally {
    await account.close();
  }
  expect(
    ipc.mock.calls.filter(([cmd]) => cmd === "send_rest_request"),
  ).toHaveLength(1);
});

test("invalid actor, fields, values and empty patches never reach transport", async () => {
  const fetchApi = vi.fn<typeof fetch>();
  const config = new Configuration({ basePath, fetchApi });
  for (const changes of [
    null,
    [],
    {},
    { nickname: undefined },
    { position: null },
    { position: 17 },
    { first_name: "raw key" },
    { firstName: "Owner", email: "other@example.test" },
    { notifyProps: { desktop: "all" } },
    { notify_props: { desktop: "all" } },
    { username: "other" },
    { id: userId },
    { roles: "system_admin" },
  ] as unknown as PatchUserRequest[]) {
    await expect(
      patchOwnProfileFields(config, userId, changes),
    ).rejects.toBeInstanceOf(TypeError);
  }
  await expect(
    patchOwnProfileFields(config, "me", change),
  ).rejects.toBeInstanceOf(TypeError);
  const cancelled = AbortSignal.abort(new Error("left"));
  await expect(
    patchOwnProfileFields(config, userId, change, cancelled),
  ).rejects.toBe(cancelled.reason);
  expect(fetchApi).not.toHaveBeenCalled();
});

test("preserves the server conflict and never repeats the write", async () => {
  const body = { status_code: 409, id: providerConflict };
  const fetchApi = vi.fn(async () => Response.json(body, { status: 409 }));
  const error = await patchOwnProfileFields(
    new Configuration({ basePath, fetchApi }),
    userId,
    change,
  ).catch((cause: unknown) => cause);
  expect(error).toBeInstanceOf(ResponseError);
  if (!(error instanceof ResponseError)) throw error;
  expect(error.response.status).toBe(409);
  await expect(error.response.json()).resolves.toEqual(body);
  expect(fetchApi).toHaveBeenCalledOnce();
});

test.each(["unexpected-id", "incomplete", "lost-response"] as const)(
  "%s leaves the patch unconfirmed with exactly one attempt",
  async (outcome) => {
    const disconnect = Error("response lost");
    const fetchApi = vi.fn(async () => {
      if (outcome === "lost-response") throw disconnect;
      if (outcome === "incomplete") return new Response(null, { status: 204 });
      return Response.json({ ...profile, id: "p".repeat(26) });
    });
    const pending = patchOwnProfileFields(
      new Configuration({ basePath, fetchApi }),
      userId,
      change,
    );
    if (outcome === "lost-response") {
      await expect(pending).rejects.toHaveProperty("cause", disconnect);
    } else {
      await expect(pending).rejects.toBeInstanceOf(TypeError);
    }
    expect(fetchApi).toHaveBeenCalledOnce();
  },
);

test.each(["cancel", "close"] as const)(
  "the account abandons a late acknowledgement after %s",
  async (outcome) => {
    let markSent!: () => void;
    const sent = new Promise<void>((resolve) => {
      markSent = resolve;
    });
    let deliver!: (head: unknown) => void;
    const response = new Promise((resolve) => {
      deliver = resolve;
    });
    ipc.mockImplementation(async (command) => {
      switch (command) {
        case "open_rest_connection":
          return 17;
        case "prepare_rest_request":
          return 21;
        case "send_rest_request":
          markSent();
          return response;
        case "close_rest_connection":
        case "cancel_rest_request":
          return undefined;
        default:
          throw Error(`Unexpected IPC command ${command}`);
      }
    });
    const account = await openAccountRestConnection(basePath, userId);
    const cancellation = new AbortController();
    const pending = account
      .patchOwnProfileFields(change, cancellation.signal)
      .catch((error: unknown) => error);
    try {
      await sent;
      if (outcome === "close") await account.close();
      else cancellation.abort(Error("left"));
      expect(await pending).toBe(
        outcome === "close" ? "cancelled" : cancellation.signal.reason,
      );
      expect(ipc).toHaveBeenCalledWith("cancel_rest_request", {
        connection: 17,
        exchange: 21,
      });
      expect(
        ipc.mock.calls.filter(([cmd]) => cmd === "send_rest_request"),
      ).toHaveLength(1);
    } finally {
      deliver({ status: 200, headers: [], hasBody: true });
      if (outcome !== "close") await account.close();
    }
  },
);
