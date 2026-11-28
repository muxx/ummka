import assert from "node:assert/strict";
import {
  ChannelsApi,
  Configuration,
  PostsApi,
  ResponseError,
  TeamsApi,
} from "../../../vendor/mattermost/index.js";

export async function checkChannelArchive(
  basePath: string,
  create: (path: string, body: object, token?: string) => Promise<Response>,
  owner: { id: string; token: string },
  member: { id: string; token: string },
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
  const peerMembership = (
    await new TeamsApi(peerConfig).getTeamMembersForUser({ userId: "me" })
  ).find((row) => row.teamId === team.id);
  assert.equal(peerMembership?.schemeAdmin, false);
  const forbidden = (error: unknown) =>
    error instanceof ResponseError && error.response.status === 403;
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
    const read = () => channels.getChannel({ channelId });
    await assert.rejects(colleague.deleteChannel({ channelId }), forbidden);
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
    const archived = await colleague.deleteChannelRaw({ channelId });
    assert.equal(archived.raw.status, 200);
    assert.equal((await archived.value()).status, "OK");
    const old = await read();
    assert.deepEqual(
      [old.id, old.teamId, old.type],
      [channelId, team.id, type],
    );
    assert.ok(old.deleteAt && old.deleteAt > 0);

    await assert.rejects(colleague.restoreChannel({ channelId }), forbidden);
    assert.equal((await read()).deleteAt, old.deleteAt);
    const restore = await channels.restoreChannelRaw({ channelId });
    assert.equal(restore.raw.status, 200);
    const active = await restore.value();
    assert.deepEqual(
      [active.id, active.teamId, active.name, active.type, active.deleteAt],
      [channelId, team.id, name, type, 0],
    );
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
    `Mattermost ${version} verified member archiving, nonmember refusal, team-admin restoration and history for public and private channels.`,
  );
}
