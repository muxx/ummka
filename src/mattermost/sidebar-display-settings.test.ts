import { expect, test, vi } from "vitest";
import {
  Configuration,
  FetchError,
  ResponseError,
} from "../../vendor/mattermost/index.js";
import {
  type SidebarDisplaySetting,
  updateSidebarDisplaySetting,
} from "./sidebar-display-settings.ts";

const userId = "u".repeat(26);
const basePath = "https://mm.example.test/team/chat";
const limit = { kind: "conversationLimit", value: 10 } as const;

test.each([
  ["conversationLimit", 10, "limit_visible_dms_gms"],
  ["conversationLimit", 15, "limit_visible_dms_gms"],
  ["conversationLimit", 20, "limit_visible_dms_gms"],
  ["conversationLimit", 40, "limit_visible_dms_gms"],
  ["separateUnreads", false, "show_unread_section"],
  ["separateUnreads", true, "show_unread_section"],
] as const)(
  "writes one owner preference for %s = %s",
  async (kind, value, name) => {
    const fetchApi = vi.fn<typeof fetch>(async () =>
      Response.json({ status: "OK" }),
    );
    const config = new Configuration({ basePath, fetchApi });
    await expect(
      updateSidebarDisplaySetting(config, userId, {
        kind,
        value,
      } as SidebarDisplaySetting),
    ).resolves.toBe("confirmed");
    expect(fetchApi).toHaveBeenCalledExactlyOnceWith(
      `${basePath}/api/v4/users/me/preferences`,
      expect.objectContaining({
        method: "PUT",
        body: JSON.stringify([
          {
            user_id: userId,
            category: "sidebar_settings",
            name,
            value: String(value),
          },
        ]),
      }),
    );
  },
);

test("invalid settings and the wrong owner format send no REST request", async () => {
  const fetchApi = vi.fn<typeof fetch>();
  const config = new Configuration({ basePath, fetchApi });
  for (const value of [undefined, null, "10", 18, 10.5, NaN, Infinity, false]) {
    await expect(
      updateSidebarDisplaySetting(config, userId, {
        kind: "conversationLimit",
        value,
      } as SidebarDisplaySetting),
    ).rejects.toThrow(TypeError);
  }
  for (const setting of [
    undefined,
    null,
    {},
    { kind: "other", value: true },
    { kind: "separateUnreads", value: "false" },
  ]) {
    await expect(
      updateSidebarDisplaySetting(
        config,
        userId,
        setting as SidebarDisplaySetting,
      ),
    ).rejects.toThrow(TypeError);
  }
  await expect(
    updateSidebarDisplaySetting(config, "me", limit),
  ).rejects.toThrow(TypeError);
  expect(fetchApi).not.toHaveBeenCalled();
});

test.each([
  [201, '{"status":"OK"}', TypeError],
  [204, null, TypeError],
  [200, '{"status":"FAIL"}', TypeError],
  [200, "{}", TypeError],
  [200, "null", TypeError],
  [200, '{"status":true}', TypeError],
  [200, "interrupted JSON", SyntaxError],
  [403, '{"status_code":403}', ResponseError],
] as const)(
  "HTTP %i with %s cannot confirm the preference",
  async (status, body, error) => {
    const fetchApi = vi.fn<typeof fetch>(
      async () => new Response(body, { status }),
    );
    const config = new Configuration({ basePath, fetchApi });
    await expect(
      updateSidebarDisplaySetting(config, userId, limit),
    ).rejects.toThrow(error);
    expect(fetchApi).toHaveBeenCalledTimes(1);
  },
);

test("preserves cancellation before and during the preference request", async () => {
  const controller = new AbortController();
  const fetchApi = vi.fn<typeof fetch>(async () => {
    controller.abort("cancelled");
    throw new Error("Fetch failed while cancelling");
  });
  const config = new Configuration({ basePath, fetchApi });
  await expect(
    updateSidebarDisplaySetting(config, userId, limit, controller.signal),
  ).rejects.toBe("cancelled");
  await expect(
    updateSidebarDisplaySetting(config, userId, limit, controller.signal),
  ).rejects.toBe("cancelled");
  expect(fetchApi).toHaveBeenCalledTimes(1);
});

test("reports a lost response and sends no retry", async () => {
  const fetchApi = vi.fn<typeof fetch>(async () => {
    throw new Error("Socket disconnected after sending the preference");
  });
  const config = new Configuration({ basePath, fetchApi });
  await expect(
    updateSidebarDisplaySetting(config, userId, limit),
  ).rejects.toThrow(FetchError);
  expect(fetchApi).toHaveBeenCalledTimes(1);
});
