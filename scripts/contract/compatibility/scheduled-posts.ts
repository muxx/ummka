import assert from "node:assert/strict";
import {
  Configuration,
  ResponseError,
  ScheduledPostApi,
} from "../../../vendor/mattermost/index.js";

async function checkUnavailableSchedule(
  session: Configuration,
  address: { userId: string; channelId: string; teamId: string },
  enabled: boolean,
  version: string,
) {
  const api = new ScheduledPostApi(session);
  const scheduledPostId = "s".repeat(26);
  const { userId, channelId, teamId } = address;
  const create = {
    channelId,
    message: "Disposable scheduling fixture",
    scheduledAt: Date.now() + 3_600_000,
  };
  const checks = [
    [
      "GET",
      () => api.getUserScheduledPosts({ teamId, includeDirectChannels: true }),
    ],
    [
      "POST",
      () => api.createScheduledPost({ createScheduledPostRequest: create }),
    ],
    [
      "PUT",
      () =>
        api.updateScheduledPost({
          scheduledPostId,
          updateScheduledPostRequest: {
            ...create,
            id: scheduledPostId,
            userId,
            createAt: Date.now(),
          },
        }),
    ],
    ["DELETE", () => api.deleteScheduledPost({ scheduledPostId })],
  ] as const;
  const code = `api.scheduled_posts.${enabled ? "license_error" : "feature_disabled"}`;
  for (const [method, execute] of checks) {
    const error: unknown = await execute().catch((error: unknown) => error);
    assert.ok(error instanceof ResponseError, `${method} must reject`);
    assert.equal(error.response.status, 400);
    const body = await error.response.json();
    assert.equal(body.status_code, 400);
    assert.equal(body.id, code);
    console.log(
      `${version}: ${method} schedule, ordinary member: HTTP 400 ${code}`,
    );
  }
}

export async function checkScheduleRefusals(
  base: string,
  adminToken: string,
  member: { token: string; userId: string },
  address: { channelId: string; teamId: string },
  version: string,
) {
  async function setScheduledPosts(enabled: boolean) {
    // The administrator is used only to set up this disposable server.
    const changed = await fetch(`${base}/api/v4/config/patch`, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ ServiceSettings: { ScheduledPosts: enabled } }),
    });
    assert.equal(changed.status, 200);
    assert.equal(
      (await changed.json()).ServiceSettings.ScheduledPosts,
      enabled,
    );
  }

  const session = new Configuration({
    basePath: base,
    accessToken: member.token,
  });
  const target = { ...address, userId: member.userId };
  await setScheduledPosts(false);
  await checkUnavailableSchedule(session, target, false, version);
  await setScheduledPosts(true);
  try {
    await checkUnavailableSchedule(session, target, true, version);
  } finally {
    await setScheduledPosts(false);
  }
}
