import assert from "node:assert/strict";
import {
  type PostsApi,
  ResponseError,
} from "../../../vendor/mattermost/index.js";

export async function checkPostReminder(
  posts: PostsApi,
  {
    userId,
    otherUserId,
    postId,
    privatePostId,
    targetTime,
  }: {
    userId: string;
    otherUserId: string;
    postId: string;
    privatePostId: string;
    targetTime: number;
  },
) {
  const request = { userId, postId, setPostReminderRequest: { targetTime } };
  const result = await posts.setPostReminderRaw(request);
  assert.equal(result.raw.status, 200);
  assert.deepEqual(await result.value(), { status: "OK" });

  for (const denied of [
    { ...request, postId: privatePostId },
    { ...request, userId: otherUserId },
  ]) {
    const error: unknown = await posts
      .setPostReminder(denied)
      .catch((failure: unknown) => failure);
    assert.ok(error instanceof ResponseError);
    assert.equal(error.response.status, 403);
    const body = await error.response.json();
    assert.equal(body.id, "api.context.permissions.app_error");
    assert.equal(body.status_code, 403);
  }
}
