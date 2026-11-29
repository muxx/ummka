import { invoke } from "@tauri-apps/api/core";
import { afterEach, expect, test, vi } from "vitest";
import {
  ChannelsApi,
  Configuration,
  ResponseError,
} from "../../vendor/mattermost/index.js";
import { accountChannelJoinRequests } from "./account-channel-join-request.ts";
import { openAccountRestConnection } from "./native-rest.ts";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(invoke).mockReset();
});

const userId = "a".repeat(26),
  channelId = "c".repeat(26);
const row = {
  id: "r".repeat(26),
  channel_id: channelId,
  user_id: userId,
  status: "pending",
  message: "First request",
  denial_reason: "",
  reviewed_by: "",
  reviewed_at: 0,
  create_at: 123,
  update_at: 124,
};
function subject(fetchApi: typeof fetch) {
  return accountChannelJoinRequests(
    new Configuration({ basePath: "https://chat.test/mm", fetchApi }),
    userId,
    (read) => read(),
  );
}
const pending = () => Response.json(row, { status: 201 });

test("reads only the selected account and channel and distinguishes an empty 404 from a material HTTP error", async () => {
  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(row))
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(new Response(" ", { status: 404 }))
    .mockResolvedValueOnce(
      Response.json({ message: "disabled" }, { status: 404 }),
    );
  const api = subject(send);
  expect(await api.readOwnChannelJoinRequest(channelId)).toMatchObject({
    id: row.id,
    channelId,
    userId,
    status: "pending",
    message: row.message,
  });
  expect(await api.readOwnChannelJoinRequest(channelId)).toBeNull();
  for (const expected of [" ", JSON.stringify({ message: "disabled" })]) {
    const e = await api
      .readOwnChannelJoinRequest(channelId)
      .catch((error: unknown) => error);
    expect(e).toBeInstanceOf(ResponseError);
    if (!(e instanceof ResponseError)) throw Error("Missing response error");
    expect(await e.response.text()).toBe(expected);
  }
  for (const [url, init] of send.mock.calls) {
    expect(url).toBe(
      `https://chat.test/mm/api/v4/channels/${channelId}/join_request`,
    );
    expect(init?.method).toBe("GET");
  }
});

test.each([
  { ...row, user_id: "b".repeat(26) },
  { ...row, channel_id: "d".repeat(26) },
  { ...row, id: "" },
  { ...row, create_at: null },
  { ...row, reviewed_by: "unknown" },
  { ...row, message: undefined },
  { ...row, status: "denied" },
  { ...row, status: "withdrawn" },
])(
  "a malformed or unrelated row cannot be the owner's pending request",
  async (bad) => {
    const send = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(bad))
      .mockResolvedValueOnce(Response.json(bad, { status: 201 }));
    const api = subject(send);
    await expect(api.readOwnChannelJoinRequest(channelId)).rejects.toThrow(
      TypeError,
    );
    await expect(api.submitOwnChannelJoinRequest(channelId)).resolves.toEqual({
      kind: "unconfirmed",
    });
    expect(send).toHaveBeenCalledTimes(2);
  },
);

test("preserves Unicode, whitespace and an existing message; checks length, target and cancellation before sending", async () => {
  const send = vi.fn<typeof fetch>().mockImplementation(async () => pending());
  const api = subject(send);
  for (const message of [undefined, " \n ", "🐾".repeat(500)]) {
    const res = await api.submitOwnChannelJoinRequest(channelId, message);
    expect(res).toMatchObject({
      kind: "pending",
      request: { message: row.message },
    });
    const call = send.mock.lastCall;
    expect(call?.[1]?.method).toBe("POST");
    expect(JSON.parse(String(call?.[1]?.body))).toEqual(
      message === undefined ? {} : { message },
    );
  }
  await expect(
    api.submitOwnChannelJoinRequest(channelId, "🐾".repeat(501)),
  ).rejects.toThrow();
  await expect(api.submitOwnChannelJoinRequest("bad", "")).rejects.toThrow();
  await expect(
    api.readOwnChannelJoinRequest(channelId, AbortSignal.abort()),
  ).rejects.toMatchObject({ name: "AbortError" });
  await expect(
    api.withdrawOwnChannelJoinRequest(channelId, AbortSignal.abort()),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(send).toHaveBeenCalledTimes(3);
});

test("only the exact short 201 is approved, and a write without confirmation is never repeated", async () => {
  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json({ status: "approved" }, { status: 201 }),
    )
    .mockResolvedValueOnce(
      Response.json(
        { ...row, user_id: "b".repeat(26), status: "approved" },
        { status: 201 },
      ),
    )
    .mockResolvedValueOnce(Response.json({ status: "approved" }))
    .mockResolvedValueOnce(new Response("{", { status: 201 }))
    .mockRejectedValueOnce(new TypeError("connection lost"))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(new Response(null, { status: 401 }));
  const api = subject(send);
  expect(await api.submitOwnChannelJoinRequest(channelId)).toEqual({
    kind: "approved",
  });
  for (let i = 0; i < 5; i++)
    expect(await api.submitOwnChannelJoinRequest(channelId)).toEqual({
      kind: "unconfirmed",
    });
  expect(await api.submitOwnChannelJoinRequest(channelId)).toEqual({
    kind: "unauthorized",
  });
  expect(send.mock.calls.map(([, init]) => init?.method)).toEqual(
    Array(7).fill("POST"),
  );
});

test("withdrawal confirms only its own cleared row and preserves the server's explicit refusal", async () => {
  const withdrawn = { ...row, status: "withdrawn", message: "" };
  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(withdrawn))
    .mockResolvedValueOnce(
      Response.json({ ...withdrawn, message: "unexpected" }),
    )
    .mockResolvedValueOnce(
      Response.json({ ...withdrawn, user_id: "b".repeat(26) }),
    )
    .mockResolvedValueOnce(Response.json(withdrawn, { status: 201 }))
    .mockResolvedValueOnce(
      Response.json(
        { id: "app.refused", message: "Refusal", status_code: 404 },
        { status: 404 },
      ),
    );
  const api = subject(send);
  expect(await api.withdrawOwnChannelJoinRequest(channelId)).toMatchObject({
    kind: "withdrawn",
    request: {
      id: row.id,
      channelId,
      userId,
      status: "withdrawn",
      message: "",
    },
  });
  for (let i = 0; i < 3; i++)
    expect(await api.withdrawOwnChannelJoinRequest(channelId)).toEqual({
      kind: "unconfirmed",
    });
  expect(await api.withdrawOwnChannelJoinRequest(channelId)).toEqual({
    kind: "refused",
    refusal: { status: 404, code: "app.refused", message: "Refusal" },
  });
  expect(send.mock.calls.map(([, init]) => init?.method)).toEqual(
    Array(5).fill("DELETE"),
  );
});

test("retiring the real account ignores a late approved mutation and leaves another account operational", async () => {
  const ipc = vi.mocked(invoke);
  ipc.mockResolvedValueOnce(17).mockResolvedValueOnce(19);
  const first = await openAccountRestConnection("https://chat.test/mm", userId);
  const second = await openAccountRestConnection(
    "https://other.test",
    "b".repeat(26),
  );
  let finish!: () => void;
  const send = vi
    .spyOn(ChannelsApi.prototype, "submitChannelJoinRequestRaw")
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () =>
            resolve({
              raw: Response.json({ status: "approved" }, { status: 201 }),
              value: async () => ({ status: "approved" }),
            });
        }),
    )
    .mockResolvedValueOnce({
      raw: Response.json({ status: "approved" }, { status: 201 }),
      value: async () => ({ status: "approved" }),
    });
  const old = first.submitOwnChannelJoinRequest(channelId);
  ipc.mockResolvedValueOnce("removed");
  await first.signOutOnDevice();
  finish();
  await expect(old).rejects.toBe("cancelled");
  await expect(first.readOwnChannelJoinRequest(channelId)).rejects.toBe(
    "cancelled",
  );
  await expect(second.submitOwnChannelJoinRequest(channelId)).resolves.toEqual({
    kind: "approved",
  });
  expect(send).toHaveBeenCalledTimes(2);
});

test("cancelling an in-flight request ignores a late native confirmation without retiring the account", async () => {
  vi.mocked(invoke).mockResolvedValueOnce(31);
  const account = await openAccountRestConnection(
    "https://chat.test/mm",
    userId,
  );
  let finish!: () => void;
  const native = vi
    .spyOn(ChannelsApi.prototype, "getMyChannelJoinRequestRaw")
    .mockImplementationOnce(
      (_target, init) =>
        new Promise((resolve) => {
          expect(init).toEqual({ signal: controller.signal });
          finish = () =>
            resolve({
              raw: Response.json(row),
              value: async () => {
                throw Error("unexpected second read");
              },
            });
        }),
    )
    .mockResolvedValueOnce({
      raw: Response.json(row),
      value: async () => {
        throw Error("unexpected second read");
      },
    });
  const controller = new AbortController();
  const reading = account.readOwnChannelJoinRequest(
    channelId,
    controller.signal,
  );
  controller.abort();
  finish();
  await expect(reading).rejects.toMatchObject({ name: "AbortError" });
  await expect(
    account.readOwnChannelJoinRequest(channelId),
  ).resolves.toMatchObject({ id: row.id, status: "pending" });
  expect(native).toHaveBeenCalledTimes(2);
});

test.each(["submit", "withdraw"] as const)(
  "aborting %s after dispatch never confirms the late server reply",
  async (action) => {
    vi.mocked(invoke).mockResolvedValueOnce(29);
    const account = await openAccountRestConnection(
      "https://chat.test/mm",
      userId,
    );
    const controller = new AbortController();
    let reply!: (response: Response) => void;
    const wire = new Promise<Response>((resolve) => {
      reply = resolve;
    });
    const method =
      action === "submit"
        ? "submitChannelJoinRequestRaw"
        : "withdrawMyChannelJoinRequestRaw";
    const confirmed = wire.then((raw) => ({
      raw,
      value: async () => {
        throw Error("Unexpected generated model read");
      },
    }));
    const send = vi
      .spyOn(ChannelsApi.prototype, method)
      .mockReturnValueOnce(confirmed);
    try {
      const result =
        action === "submit"
          ? account.submitOwnChannelJoinRequest(
              channelId,
              "Join",
              controller.signal,
            )
          : account.withdrawOwnChannelJoinRequest(channelId, controller.signal);
      expect(send.mock.calls[0]?.[1]).toEqual({ signal: controller.signal });
      controller.abort();
      reply(
        action === "submit"
          ? pending()
          : Response.json({ ...row, message: "", status: "withdrawn" }),
      );
      await expect(result).rejects.toMatchObject({ name: "AbortError" });
      expect(send).toHaveBeenCalledTimes(1);
    } finally {
      await account.close();
    }
  },
);
