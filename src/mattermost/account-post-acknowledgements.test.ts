import { invoke } from "@tauri-apps/api/core";
import { beforeEach, expect, test, vi } from "vitest";
import {
  Configuration,
  PostsApi,
  ResponseError,
} from "../../vendor/mattermost/index.js";
import { accountPostAcknowledgements } from "./account-post-acknowledgements.ts";
import { openAccountRestConnection } from "./native-rest.ts";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const ipc = vi.mocked(invoke);
beforeEach(() => {
  ipc.mockReset();
});

const basePath = "https://chat.example.test/team/chat";
const userId = "u".repeat(26);
const target = { postId: "p".repeat(26), channelId: "c".repeat(26) };
const url = `${basePath}/api/v4/users/me/posts/${target.postId}/ack`;
const wire = {
  user_id: userId,
  post_id: target.postId,
  channel_id: target.channelId,
  acknowledged_at: 1730000000000,
  remote_id: "r".repeat(26),
};

function setup(fetchApi: typeof fetch) {
  const transport = vi.fn(fetchApi);
  const account = accountPostAcknowledgements(
    new PostsApi(
      new Configuration({
        basePath,
        accessToken: "fixture",
        fetchApi: transport,
      }),
    ),
    userId,
    (read, signal = new AbortController().signal) => read(signal),
  );
  return { account, transport };
}

test("signed acknowledgement writes use the original install, self and post with empty bodies", async () => {
  const { account, transport } = setup(async (input, init) => {
    expect(String(input)).toBe(url);
    expect(new Headers(init?.headers).get("Authorization")).toBe(
      "Bearer fixture",
    );
    expect(new Headers(init?.headers).has("Content-Type")).toBe(false);
    expect(init?.body).toBeUndefined();
    return Response.json(init?.method === "POST" ? wire : { status: "OK" });
  });
  await expect(account.addOwnPostAcknowledgement(target)).resolves.toEqual({
    userId,
    ...target,
    acknowledgedAt: wire.acknowledged_at,
    remoteId: wire.remote_id,
  });
  await expect(
    account.removeOwnPostAcknowledgement(target.postId),
  ).resolves.toBeUndefined();
  expect(transport.mock.calls.map(([, init]) => init?.method)).toEqual([
    "POST",
    "DELETE",
  ]);
});

test.each([
  { user_id: "v".repeat(26) },
  { post_id: "q".repeat(26) },
  { channel_id: "d".repeat(26) },
  { channel_id: undefined },
  { acknowledged_at: undefined },
  { acknowledged_at: "1730000000000" },
  { acknowledged_at: 0 },
  { acknowledged_at: 1.5 },
  { acknowledged_at: Number.MAX_SAFE_INTEGER + 1 },
  { remote_id: 5 },
])("rejects a malformed addition without a second write %o", async (fields) => {
  const { account, transport } = setup(async () =>
    Response.json({ ...wire, ...fields }),
  );
  await expect(
    account.addOwnPostAcknowledgement(target),
  ).rejects.toBeInstanceOf(TypeError);
  expect(transport).toHaveBeenCalledOnce();
});

test.each(["POST", "DELETE"] as const)(
  "keeps %s uncertain after an unexpected success status or lost reply",
  async (verb) => {
    const command = (
      account: ReturnType<typeof accountPostAcknowledgements>,
    ) =>
      verb === "POST"
        ? account.addOwnPostAcknowledgement(target)
        : account.removeOwnPostAcknowledgement(target.postId);
    const unconfirmed = setup(async () =>
      Response.json(verb === "POST" ? wire : { status: "OK" }, { status: 201 }),
    );
    await expect(command(unconfirmed.account)).rejects.toBeInstanceOf(
      TypeError,
    );
    expect(unconfirmed.transport).toHaveBeenCalledOnce();

    const cause = Error(
      "reply disappeared after the server received the write",
    );
    const lost = setup(async () => {
      throw cause;
    });
    await expect(command(lost.account)).rejects.toHaveProperty("cause", cause);
    expect(lost.transport).toHaveBeenCalledOnce();
  },
);

test("distinguishes the server deadline from other refusal and requires the exact removal status", async () => {
  const malformed = setup(async () => Response.json({ status: "pending" }));
  await expect(
    malformed.account.removeOwnPostAcknowledgement(target.postId),
  ).rejects.toBeInstanceOf(TypeError);
  expect(malformed.transport).toHaveBeenCalledOnce();

  for (const id of [
    "api.acknowledgement.delete.deadline.app_error",
    "api.context.permissions.app_error",
  ]) {
    const body = { id, status_code: 403 };
    const denied = setup(async () => Response.json(body, { status: 403 }));
    const error = await denied.account
      .removeOwnPostAcknowledgement(target.postId)
      .catch((value: unknown) => value);
    expect(error).toBeInstanceOf(ResponseError);
    if (!(error instanceof ResponseError)) throw error;
    expect(error.response.status).toBe(403);
    await expect(error.response.json()).resolves.toEqual(body);
    expect(denied.transport).toHaveBeenCalledOnce();
  }
});

test("rejects a malformed or cancelled target before either write", async () => {
  const { account, transport } = setup(async () => Response.json(wire));
  await expect(
    account.addOwnPostAcknowledgement({ ...target, channelId: "wrong" }),
  ).rejects.toBeInstanceOf(TypeError);
  await expect(
    account.removeOwnPostAcknowledgement("wrong"),
  ).rejects.toBeInstanceOf(TypeError);
  const signal = AbortSignal.abort(Error("caller left"));
  await expect(account.addOwnPostAcknowledgement(target, signal)).rejects.toBe(
    signal.reason,
  );
  await expect(
    account.removeOwnPostAcknowledgement(target.postId, signal),
  ).rejects.toBe(signal.reason);
  expect(transport).not.toHaveBeenCalled();
});

test.each(["caller", "connection"] as const)(
  "cancels an already sent acknowledgement when the %s leaves",
  async (leaving) => {
    let markSent!: () => void;
    let deliver!: (head: unknown) => void;
    const sent = new Promise<void>((resolve) => {
      markSent = resolve;
    });
    const response = new Promise((resolve) => {
      deliver = resolve;
    });
    ipc.mockImplementation(async (command, args) => {
      switch (command) {
        case "open_rest_connection":
          return (args as { userId: string }).userId === userId ? 17 : 18;
        case "prepare_rest_request":
          expect(args).toEqual({ connection: 17 });
          return 21;
        case "send_rest_request":
          expect(args).toMatchObject({
            connection: 17,
            exchange: 21,
            url,
            method: "POST",
          });
          markSent();
          return response;
        case "cancel_rest_request":
        case "close_rest_connection":
          return undefined;
        default:
          throw Error(`Unexpected IPC command ${command}`);
      }
    });
    const account = await openAccountRestConnection(basePath, userId);
    const cancellation = new AbortController();
    const pending = account
      .addOwnPostAcknowledgement(target, cancellation.signal)
      .catch((cause: unknown) => cause);
    await sent;
    if (leaving === "connection") await account.close();
    else cancellation.abort(Error("caller left"));
    const replacement = await openAccountRestConnection(
      basePath,
      "v".repeat(26),
    );
    try {
      deliver({ status: 200, headers: [], hasBody: true });
      expect(await pending).toBe(
        leaving === "caller" ? cancellation.signal.reason : "cancelled",
      );
      expect(ipc).toHaveBeenCalledWith("cancel_rest_request", {
        connection: 17,
        exchange: 21,
      });
      expect(
        ipc.mock.calls.filter(([command]) => command === "send_rest_request"),
      ).toHaveLength(1);
    } finally {
      await Promise.all([account.close(), replacement.close()]);
    }
  },
);
