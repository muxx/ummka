// @vitest-environment node
import { expect, test, vi } from "vitest";
import { Configuration, ResponseError } from "../../vendor/mattermost/index.js";
import { updateFormattingBarPreference } from "./account-formatting-bar.ts";

const userId = "u".repeat(26);
const basePath = "https://fixture.test/install";

function setup() {
  const fetchApi = vi.fn<typeof fetch>();
  return { config: new Configuration({ basePath, fetchApi }), fetchApi };
}

test("writes only the requested formatting visibility for the signed owner", async () => {
  const { config, fetchApi } = setup();
  fetchApi.mockImplementation(async () => Response.json({ status: "OK" }));
  for (const context of ["post", "comment", "edit"] as const) {
    for (const hidden of [true, false]) {
      await expect(
        updateFormattingBarPreference(config, userId, context, hidden),
      ).resolves.toBe("confirmed");
      expect(fetchApi).toHaveBeenLastCalledWith(
        `${basePath}/api/v4/users/me/preferences`,
        expect.objectContaining({
          method: "PUT",
          body: JSON.stringify([
            {
              user_id: userId,
              category: "advanced_text_editor",
              name: context,
              value: String(hidden),
            },
          ]),
        }),
      );
    }
  }
  expect(fetchApi).toHaveBeenCalledTimes(6);
});

test("rejects invalid context, value, owner and a cancelled input before HTTP", async () => {
  const { config, fetchApi } = setup();
  await expect(
    updateFormattingBarPreference(config, "wrong-user", "post", true),
  ).rejects.toThrow("account");
  await expect(
    updateFormattingBarPreference(config, userId, "draft" as "edit", true),
  ).rejects.toThrow("preference");
  await expect(
    updateFormattingBarPreference(
      config,
      userId,
      "post",
      "false" as unknown as boolean,
    ),
  ).rejects.toThrow("preference");
  const reason = Error("Different editor");
  await expect(
    updateFormattingBarPreference(
      config,
      userId,
      "post",
      true,
      AbortSignal.abort(reason),
    ),
  ).rejects.toBe(reason);
  expect(fetchApi).not.toHaveBeenCalled();
});

test("requires status 200 and an OK receipt, preserving refusal and late cancellation", async () => {
  const { config, fetchApi } = setup();
  fetchApi.mockResolvedValueOnce(
    Response.json({ status: "OK" }, { status: 202 }),
  );
  fetchApi.mockResolvedValueOnce(Response.json({ status: "pending" }));
  fetchApi.mockResolvedValueOnce(
    Response.json({ status_code: 403 }, { status: 403 }),
  );
  for (let attempt = 0; attempt < 2; attempt++)
    await expect(
      updateFormattingBarPreference(config, userId, "edit", true),
    ).rejects.toThrow("did not confirm");
  await expect(
    updateFormattingBarPreference(config, userId, "edit", true),
  ).rejects.toMatchObject({
    name: ResponseError.name,
    response: { status: 403 },
  });

  let publish!: (response: Response) => void;
  fetchApi.mockReturnValueOnce(
    new Promise((resolve) => {
      publish = resolve;
    }),
  );
  const controller = new AbortController();
  const write = updateFormattingBarPreference(
    config,
    userId,
    "edit",
    false,
    controller.signal,
  );
  await vi.waitFor(() => expect(fetchApi).toHaveBeenCalledTimes(4));
  const reason = Error("Cancelled formatting bar write");
  controller.abort(reason);
  publish(Response.json({ status: "OK" }));
  await expect(write).rejects.toBe(reason);
  expect(fetchApi).toHaveBeenCalledTimes(4);
});
