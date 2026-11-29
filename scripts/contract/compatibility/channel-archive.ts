import assert from "node:assert/strict";
import { accountTeamChannelChanges } from "../../../src/mattermost/account-team-channel-changes.ts";
import {
  ChannelsApi,
  Configuration,
  PostsApi,
  TeamsApi,
} from "../../../vendor/mattermost/index.js";

export async function checkChannelArchive(
  basePath: string,
  create: (path: string, body: object, token?: string) => Promise<Response>,
  owner: { id: string; token: string },
  member: { id: string; token: string },
  systemToken: string,
  version: string,
) {
  const config = new Configuration({ basePath, accessToken: owner.token });
  const channels = new ChannelsApi(config);
  const team = await (
    await create(
      "teams",
      {
        name: "archive-contract",
        display_name: "Archive fixture",
        type: "O",
        allow_open_invite: true,
      },
      owner.token,
    )
  ).json();
  await create(
    `teams/${team.id}/members`,
    { team_id: team.id, user_id: member.id },
    owner.token,
  );
  const teams = new TeamsApi(config);
  const membership = (await teams.getTeamMembersForUser({ userId: "me" })).find(
    (row) => row.teamId === team.id,
  );
  assert.equal(membership?.schemeAdmin, true);
  const peerConfig = new Configuration({ basePath, accessToken: member.token });
  const colleague = new ChannelsApi(peerConfig);
  const wrap = (api: ChannelsApi) =>
    accountTeamChannelChanges(api, (run, signal) =>
      run(signal ?? new AbortController().signal),
    );
  const admin = wrap(channels);
  const regular = wrap(colleague);
  const peerMembership = (
    await new TeamsApi(peerConfig).getTeamMembersForUser({ userId: "me" })
  ).find((row) => row.teamId === team.id);
  assert.equal(peerMembership?.schemeAdmin, false);
  for (const [type, name] of [
    ["O", "archive-public"],
    ["P", "archive-private"],
  ]) {
    const { id: channelId } = await channels.createChannel({
      createChannelRequest: {
        teamId: team.id,
        name,
        displayName: "Stored channel",
        type,
      },
    });
    assert.ok(channelId);
    const target = { teamId: team.id, channelId };
    // The channel-by-ID cache can be repopulated by a read started before archive.
    const read = async () => {
      const joined = await channels.getChannelsForTeamForUser({
        userId: "me",
        teamId: team.id,
        includeDeleted: true,
      });
      const channel = joined.find((row) => row.id === channelId);
      assert.ok(channel, `Missing channel ${channelId} in the team membership`);
      assert.deepEqual(
        [channel.teamId, channel.name, channel.type],
        [team.id, name, type],
      );
      return channel;
    };
    const outside = await regular.changeTeamChannelArchive(target, "archive");
    assert.equal(outside.kind, "refused");
    assert.equal(outside.refusal.status, 403);
    assert.equal((await read()).deleteAt, 0);
    await channels.addChannelMember({
      channelId,
      addChannelMemberRequest: { userId: member.id },
    });
    const message = await (
      await create(
        "posts",
        { message: "Keep this history", channel_id: channelId },
        owner.token,
      )
    ).json();
    const archived = await regular.changeTeamChannelArchive(target, "archive");
    assert.deepEqual(archived, { kind: "applied", channelId });
    const archivedAt = (await read()).deleteAt;
    assert.ok(
      archivedAt !== undefined &&
        Number.isSafeInteger(archivedAt) &&
        archivedAt > 0,
    );

    const denied = await regular.changeTeamChannelArchive(target, "restore");
    assert.equal(denied.kind, "refused");
    assert.equal(denied.refusal.status, 403);
    assert.equal((await read()).deleteAt, archivedAt);

    // Restore checks the server's channel-by-ID cache before touching SQL.
    // Clear it on the test server after verifying the archived membership.
    const invalidated = await fetch(`${basePath}/api/v4/caches/invalidate`, {
      method: "POST",
      headers: { Authorization: `Bearer ${systemToken}` },
    });
    assert.equal(invalidated.status, 200);
    assert.deepEqual(await invalidated.json(), { status: "OK" });

    const restore = await admin.changeTeamChannelArchive(target, "restore");
    assert.deepEqual(restore, { kind: "applied", channelId });
    assert.equal((await read()).deleteAt, 0);
    const own = await channels.getChannelMember({ channelId, userId: "me" });
    const peer = await colleague.getChannelMember({ channelId, userId: "me" });
    assert.deepEqual(
      [own.channelId, own.userId, peer.channelId, peer.userId],
      [channelId, owner.id, channelId, member.id],
    );
    const saved = await new PostsApi(config).getPost({ postId: message.id });
    assert.deepEqual(
      [saved.id, saved.channelId, saved.message],
      [message.id, channelId, "Keep this history"],
    );
  }
  console.log(
    `Mattermost ${version} verified member archiving, nonmember refusal, team-admin restoration, fresh archive state from joined channels by ID and preserved history for public and private channels.`,
  );
}
