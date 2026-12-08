import { expect, test, vi } from "vitest";
import { Configuration, ResponseError } from "../../vendor/mattermost/index.js";
import {
  readOwnCustomStatus,
  writeOwnCustomStatus,
} from "./own-custom-status.ts";

const userId = "a".repeat(26);
const basePath = "https://status.test";

test("writes only the signed owner and counts Unicode code points", async () => {
  const fetchApi = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
    Response.json({ status: "OK" }),
  );
  const config = new Configuration({ basePath, fetchApi });
  const text = "🍎".repeat(100);
  await writeOwnCustomStatus(config, { emoji: "apple", text });
  expect(fetchApi.mock.calls[0][0]).toBe(
    `${basePath}/api/v4/users/me/status/custom`,
  );
  expect(JSON.parse(String(fetchApi.mock.calls[0][1]?.body))).toEqual({
    emoji: "apple",
    text,
  });
  await expect(
    writeOwnCustomStatus(config, { emoji: "apple", text: `${text}🍎` }),
  ).rejects.toThrow();
  await expect(
    writeOwnCustomStatus(config, {
      emoji: "apple",
      text: "",
      duration: "today",
    }),
  ).rejects.toThrow();
  await expect(
    writeOwnCustomStatus(config, {
      emoji: "apple",
      text: "",
      duration: "date_and_time",
      expiresAt: "2000-01-01T00:00:00Z",
    }),
  ).rejects.toThrow();
  expect(fetchApi).toHaveBeenCalledTimes(1);
  const timed = {
    emoji: "apple",
    text: "",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  };
  await writeOwnCustomStatus(config, timed);
  expect(JSON.parse(String(fetchApi.mock.calls[1][1]?.body))).toEqual({
    emoji: "apple",
    text: "",
    expires_at: timed.expiresAt,
  });
  await writeOwnCustomStatus(config, null);
  expect(fetchApi.mock.calls[2][1]?.method).toBe("DELETE");
  expect(fetchApi.mock.calls[2][1]?.body).toBeUndefined();
});

test("rejects a malformed receipt and another user's readback", async () => {
  const config = new Configuration({
    basePath,
    fetchApi: async () => Response.json({ status: "unknown" }),
  });
  await expect(writeOwnCustomStatus(config, null)).rejects.toThrow(
    /confirmation/,
  );
  const own = new Configuration({
    basePath,
    fetchApi: async () => Response.json({ id: "b".repeat(26), update_at: 100 }),
  });
  await expect(readOwnCustomStatus(own, userId)).rejects.toThrow(/profile/);
});

test("read, set and clear release rejected exchanges and preserve the original HTTP status", async () => {
  const cancel = vi.fn();
  const config = new Configuration({
    basePath,
    fetchApi: async () =>
      new Response(new ReadableStream({ cancel }), { status: 403 }),
  });
  for (const run of [
    () => readOwnCustomStatus(config, userId),
    () => writeOwnCustomStatus(config, { emoji: "wave", text: "" }),
    () => writeOwnCustomStatus(config, null),
  ]) {
    await expect(run()).rejects.toMatchObject({ response: { status: 403 } });
  }
  expect(cancel).toHaveBeenCalledTimes(3);
});

test("accepts a text-only status with the canonical zero time and rejects an empty or timed zero status", async () => {
  const fetchApi = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
    Response.json({ status: "OK" }),
  );
  const config = new Configuration({ basePath, fetchApi });
  const status = {
    emoji: "",
    text: "On call",
    expiresAt: "0001-01-01T00:00:00Z",
  };
  await writeOwnCustomStatus(config, status);
  expect(JSON.parse(String(fetchApi.mock.calls[0][1]?.body))).toEqual({
    emoji: "",
    text: "On call",
    expires_at: status.expiresAt,
  });
  await expect(
    writeOwnCustomStatus(config, { ...status, text: "" }),
  ).rejects.toThrow();
  await expect(
    writeOwnCustomStatus(config, { ...status, duration: "one_hour" }),
  ).rejects.toThrow();
  expect(fetchApi).toHaveBeenCalledOnce();
});

test("identifies a removed custom emoji from Mattermost's refusal", async () => {
  const config = new Configuration({
    basePath,
    fetchApi: async () =>
      Response.json(
        {
          id: "api.custom_status.set_custom_statuses.emoji_not_found",
          status_code: 400,
        },
        { status: 400 },
      ),
  });
  await expect(
    writeOwnCustomStatus(config, { emoji: "removed", text: "Focus" }),
  ).rejects.toMatchObject({ reason: "emoji" });
});

test("only confirmed Mattermost errors classify a write as refused or disabled", async () => {
  for (const [status, code, reason] of [
    [403, "api.user.refused", "refused"],
    [501, "api.custom_status.disabled", "disabled"],
    [501, "gateway.other", undefined],
  ] as const) {
    const config = new Configuration({
      basePath,
      fetchApi: async () =>
        Response.json({ status_code: status, id: code }, { status }),
    });
    const result = await writeOwnCustomStatus(config, null).catch(
      (error: unknown) => error,
    );
    expect(result).toBeInstanceOf(ResponseError);
    expect((result as { reason?: string }).reason).toBe(reason);
  }
  const config = new Configuration({
    basePath,
    fetchApi: async () => new Response("<html>timeout</html>", { status: 408 }),
  });
  const result = await writeOwnCustomStatus(config, null).catch(
    (error: unknown) => error,
  );
  expect(result).toBeInstanceOf(ResponseError);
  expect(result).not.toHaveProperty("reason");
});
