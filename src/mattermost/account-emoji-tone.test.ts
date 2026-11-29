// @vitest-environment node
import { expect, test, vi } from "vitest";
import { Configuration, ResponseError } from "../../vendor/mattermost/index.js";
import { updateEmojiTonePreference } from "./account-emoji-tone.ts";
import type { StandardEmojiTone } from "./standard-emoji-picker.ts";

const basePath = "https://example.test/mm";
const userId = "a".repeat(26);

test("each supported tone, including default, sends one preference for the authenticated owner", async () => {
  const fetchApi = vi.fn<typeof fetch>(async () =>
    Response.json({ status: "OK" }),
  );
  const config = new Configuration({ basePath, fetchApi });
  const tones = [
    "default",
    "1F3FB",
    "1F3FC",
    "1F3FD",
    "1F3FE",
    "1F3FF",
  ] as const satisfies readonly StandardEmojiTone[];
  for (const tone of tones) {
    await expect(updateEmojiTonePreference(config, userId, tone)).resolves.toBe(
      "confirmed",
    );
    expect(fetchApi).toHaveBeenLastCalledWith(
      `${basePath}/api/v4/users/me/preferences`,
      expect.objectContaining({
        method: "PUT",
        body: JSON.stringify([
          {
            user_id: userId,
            category: "emoji",
            name: "emoji_skintone",
            value: tone,
          },
        ]),
      }),
    );
  }
  expect(fetchApi).toHaveBeenCalledTimes(tones.length);
});

test("rejects unknown and already cancelled selections before dispatch and preserves genuine refusal", async () => {
  const fetchApi = vi.fn<typeof fetch>(async () =>
    Response.json({}, { status: 403 }),
  );
  const config = new Configuration({ basePath, fetchApi });
  for (const value of ["1f3fb", "1F3FA", "", "unknown", 1, undefined]) {
    await expect(
      updateEmojiTonePreference(config, userId, value as StandardEmojiTone),
    ).rejects.toThrow("Invalid Mattermost emoji tone");
  }
  await expect(
    updateEmojiTonePreference(config, "invalid", "default"),
  ).rejects.toThrow("Invalid Mattermost account");
  const reason = Error("Changed account");
  await expect(
    updateEmojiTonePreference(
      config,
      userId,
      "default",
      AbortSignal.abort(reason),
    ),
  ).rejects.toBe(reason);
  expect(fetchApi).not.toHaveBeenCalled();

  await expect(
    updateEmojiTonePreference(config, userId, "1F3FB"),
  ).rejects.toMatchObject({
    name: ResponseError.name,
    response: { status: 403 },
  });
  expect(fetchApi).toHaveBeenCalledOnce();
  fetchApi.mockResolvedValueOnce(Response.json({ status: "pending" }));
  await expect(
    updateEmojiTonePreference(config, userId, "1F3FC"),
  ).rejects.toThrow("did not confirm");
  expect(fetchApi).toHaveBeenCalledTimes(2);
});
