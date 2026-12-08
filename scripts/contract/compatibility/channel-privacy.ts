import assert from "node:assert/strict";
import {
  ChannelsApi,
  Configuration,
  ResponseError,
} from "../../../vendor/mattermost/index.js";
import { subscribe } from "./event-stream.ts";

export async function checkChannelPrivacy(
  base: string,
  teamId: string,
  defaultId: string,
  admin: Configuration,
  member: { id: string; token: string },
  nonmemberToken: string,
  version: string,
) {
  const channels = new ChannelsApi(admin);
  const ordinary = new ChannelsApi(
    new Configuration({ basePath: base, accessToken: member.token }),
  );
  const publicViewer = new ChannelsApi(
    new Configuration({ basePath: base, accessToken: nonmemberToken }),
  );
  const room = await channels.createChannel({
    createChannelRequest: {
      teamId,
      type: "O",
      name: "privacy-contract",
      displayName: "Privacy contract",
    },
  });
  const channelId = room.id;
  assert.ok(channelId);
  const address = { channelId, userId: member.id };
  await channels.addChannelMember({
    channelId,
    addChannelMemberRequest: { userId: member.id },
  });

  const privacyChange = (id: string, privacy: "O" | "P") => ({
    channelId: id,
    updateChannelPrivacyRequest: { privacy },
  });
  await assert.rejects(
    ordinary.updateChannelPrivacy(privacyChange(channelId, "P")),
    (error) => error instanceof ResponseError && error.response.status === 403,
  );
  await assert.rejects(
    channels.updateChannelPrivacy(privacyChange(defaultId, "P")),
    (error) => error instanceof ResponseError && error.response.status === 400,
  );
  const directMessagePrivacy = {
    channelId,
    updateChannelPrivacyRequest: { privacy: "D" },
  } as const;
  await assert.rejects(
    // @ts-expect-error The API must reject this unsupported wire value.
    channels.updateChannelPrivacy(directMessagePrivacy),
    (error) => error instanceof ResponseError && error.response.status === 400,
  );
  assert.equal((await ordinary.getChannel({ channelId })).type, "O");
  assert.equal((await publicViewer.getChannel({ channelId })).type, "O");

  const streams = [member.token, nonmemberToken].map((token) =>
    subscribe(base, token, "", 0),
  );
  try {
    await Promise.all(
      streams.map((stream) => stream.until((frame) => frame.event === "hello")),
    );
    const result = await channels.updateChannelPrivacyRaw(
      privacyChange(channelId, "P"),
    );
    assert.equal(result.raw.status, 200);
    const converted = await result.value();
    assert.equal(converted.id, channelId);
    assert.equal(converted.teamId, teamId);
    assert.equal(converted.type, "P");
    for (const stream of streams) {
      const event = await stream.until(
        (frame) =>
          frame.event === "channel_converted" &&
          frame.data?.channel_id === channelId,
      );
      assert.equal(
        event.data?.channel_type,
        version === "10.10.1" ? undefined : "P",
      );
      assert.equal(event.broadcast?.team_id, teamId);
      assert.ok(!event.broadcast?.channel_id);
      assert.ok(!event.broadcast?.user_id);
    }
    assert.equal((await ordinary.getChannel({ channelId })).type, "P");
    assert.equal((await ordinary.getChannelMember(address)).userId, member.id);

    await assert.rejects(
      ordinary.updateChannelPrivacy(privacyChange(channelId, "O")),
      (error) =>
        error instanceof ResponseError && error.response.status === 403,
    );
    assert.equal((await ordinary.getChannel({ channelId })).type, "P");
    await assert.rejects(
      publicViewer.getChannel({ channelId }),
      (error) =>
        error instanceof ResponseError && error.response.status === 403,
    );
    const opened = await channels.updateChannelPrivacy(
      privacyChange(channelId, "O"),
    );
    assert.equal(opened.id, channelId);
    assert.equal(opened.type, "O");
    assert.equal((await ordinary.getChannel({ channelId })).type, "O");
  } finally {
    await Promise.all(streams.map((stream) => stream.close()));
  }
  console.log(
    `Mattermost ${version} verified channel privacy rights, stable identity and membership, Town Square protection and the conversion event for members and nonmembers.`,
  );
}
