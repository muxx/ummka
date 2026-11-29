import assert from "node:assert/strict";
import { accountChannelJoinRequests } from "../../../src/mattermost/account-channel-join-request.ts";
import {
  type Configuration,
  PostsApi,
  ResponseError,
} from "../../../vendor/mattermost/index.js";

type Account = { config: Configuration; id: string };
export async function checkOwnChannelJoinRequests(
  version: string,
  channelId: string,
  reader: Account,
  creator: Account,
) {
  const ownRequests = accountChannelJoinRequests(
    reader.config,
    reader.id,
    (read) => read(),
  );
  if (version === "12.1.0") {
    assert.equal(await ownRequests.readOwnChannelJoinRequest(channelId), null);
    const requested = await ownRequests.submitOwnChannelJoinRequest(
      channelId,
      "🐾".repeat(500),
    );
    assert.ok(requested.kind === "pending");
    assert.equal(requested.request.userId, reader.id);
    assert.equal(requested.request.message, "🐾".repeat(500));
    await assert.rejects(
      new PostsApi(reader.config).getPostsForChannel({
        channelId: channelId,
        page: 0,
        perPage: 1,
      }),
      (error: unknown) =>
        error instanceof ResponseError && error.response.status === 403,
    );
    const channelCreator = accountChannelJoinRequests(
      creator.config,
      creator.id,
      (read) => read(),
    );
    assert.equal(
      await channelCreator.readOwnChannelJoinRequest(channelId),
      null,
    );

    assert.deepEqual(
      await ownRequests.readOwnChannelJoinRequest(channelId),
      requested.request,
    );
    assert.deepEqual(
      await ownRequests.submitOwnChannelJoinRequest(
        channelId,
        "A different message",
      ),
      requested,
    );
    const removed = await ownRequests.withdrawOwnChannelJoinRequest(channelId);
    assert.ok(removed.kind === "withdrawn");
    assert.equal(removed.request.id, requested.request.id);
    assert.equal(removed.request.message, "");
    assert.equal(await ownRequests.readOwnChannelJoinRequest(channelId), null);
    const absent = await ownRequests.withdrawOwnChannelJoinRequest(channelId);
    assert.ok(absent.kind === "refused");
    assert.equal(
      absent.refusal.code,
      "app.channel.join_request.not_found.app_error",
    );
  } else {
    await assert.rejects(
      ownRequests.readOwnChannelJoinRequest(channelId),
      (error: unknown) =>
        error instanceof ResponseError && error.response.status === 404,
    );
    const unsupported =
      await ownRequests.submitOwnChannelJoinRequest(channelId);
    assert.ok(unsupported.kind === "refused");
    assert.equal(unsupported.refusal.code, "api.context.404.app_error");
  }
  console.log(
    `Mattermost ${version} verified own join requests on the account connection.`,
  );
}
