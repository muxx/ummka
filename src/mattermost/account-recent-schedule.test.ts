import { expect, test, vi } from "vitest";
import { Configuration } from "../../vendor/mattermost/index.js";
import {
  projectRecentSchedule,
  updateRecentSchedulePreference,
} from "./account-recent-schedule.ts";
import { projectComposerPreferences } from "./saved-composer-preferences.ts";

const userId = "a".repeat(26);
const category = "scheduled_posts";
const name = "recently_used_custom_time";
const choice = { scheduledAt: 1_793_514_600_000, updatedAt: 1_793_500_000_000 };

const preference = (value: string) => ({ userId, category, name, value });

test("shares the account preferences snapshot and rejects malformed recent choices alone", () => {
  const existing = [
    { userId, category: "advanced_text_editor", name: "edit", value: "true" },
    { userId, category: "emoji", name: "emoji_skintone", value: "1F3FB" },
  ];
  expect(
    projectComposerPreferences([
      ...existing,
      preference('{"timestamp":1793514600000,"update_at":1793500000000}'),
    ]),
  ).toEqual({
    formattingBarHidden: { post: false, comment: false, edit: true },
    emojiTone: "1F3FB",
    recentSchedule: choice,
  });
  for (const value of [
    "",
    "bad syntax",
    "null",
    "[]",
    '{"timestamp":"1793514600000","update_at":1793500000000}',
    '{"timestamp":1793514600000}',
    '{"timestamp":1793514600000,"update_at":0}',
    '{"timestamp":1e22,"update_at":1793500000000}',
  ]) {
    expect(projectRecentSchedule([preference(value)])).toBeNull();
    expect(
      projectComposerPreferences([...existing, preference(value)]),
    ).toEqual({
      formattingBarHidden: { post: false, comment: false, edit: true },
      emojiTone: "1F3FB",
      recentSchedule: null,
    });
  }
});

test("sends one exact Mattermost preference at the signed account boundary", async () => {
  const request = vi.fn(async () => Response.json({ status: "OK" }));
  const config = new Configuration({
    basePath: "https://example.test/prefix",
    accessToken: "fixture",
    fetchApi: request,
  });
  await expect(
    updateRecentSchedulePreference(config, userId, choice),
  ).resolves.toBe("confirmed");
  expect(request).toHaveBeenCalledExactlyOnceWith(
    "https://example.test/prefix/api/v4/users/me/preferences",
    expect.objectContaining({
      method: "PUT",
      body: JSON.stringify([
        {
          user_id: userId,
          category,
          name,
          value: '{"timestamp":1793514600000,"update_at":1793500000000}',
        },
      ]),
    }),
  );

  expect(() => updateRecentSchedulePreference(config, "wrong", choice)).toThrow(
    TypeError,
  );
  expect(() =>
    updateRecentSchedulePreference(config, userId, {
      ...choice,
      scheduledAt: 0,
    }),
  ).toThrow(TypeError);
  const signal = AbortSignal.abort("retired");
  expect(() =>
    updateRecentSchedulePreference(config, userId, choice, signal),
  ).toThrow("retired");
  expect(request).toHaveBeenCalledOnce();
});
