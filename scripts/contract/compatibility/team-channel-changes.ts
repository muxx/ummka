import assert from "node:assert/strict";
import {
  ChannelsApi,
  type Configuration,
  ResponseError,
  UsersApi,
} from "../../../vendor/mattermost/index.js";

export async function checkTeamChannelChanges(
  creator: Configuration,
  colleague: Configuration,
  anonymous: Configuration,
  teamId: string,
  version: string,
) {
  const channels = new ChannelsApi(creator);
  const viewer = await new UsersApi(creator).getUser({ userId: "me" });
  const peer = await new UsersApi(colleague).getUser({ userId: "me" });
  for (const who of [viewer, peer]) {
    assert.ok(who.id && who.roles);
    const roles = who.roles.split(" ");
    assert.ok(roles.includes("system_user") && !roles.includes("system_admin"));
  }
  assert.notEqual(viewer.id, peer.id);
  for (const type of ["O", "P"]) {
    const name = type === "O" ? "release-public" : "release-private";
    const input = {
      teamId,
      name,
      displayName: "Release notes",
      type,
      header: "This week",
      purpose: "Release announcements",
    };
    const create = await channels.createChannelRaw({
      createChannelRequest: input,
    });
    assert.equal(create.raw.status, 201);
    const room = await create.value();
    assert.ok(room.id && /^[a-z0-9]{26}$/.test(room.id));
    const channelId = room.id;
    assert.deepEqual(
      [
        room.teamId,
        room.name,
        room.displayName,
        room.type,
        room.header,
        room.purpose,
      ],
      [teamId, name, input.displayName, type, input.header, input.purpose],
    );
    const own = await channels.getChannelMember({ channelId, userId: "me" });
    assert.deepEqual([own.channelId, own.userId], [channelId, viewer.id]);
    const statusIs = (code: number) => (e: unknown) =>
      e instanceof ResponseError && e.response.status === code;
    await assert.rejects(
      channels.createChannel({ createChannelRequest: input }),
      statusIs(400),
    );
    await assert.rejects(
      new ChannelsApi(anonymous).createChannel({ createChannelRequest: input }),
      statusIs(401),
    );
    if (type === "P")
      await assert.rejects(
        new ChannelsApi(colleague).patchChannel({
          channelId,
          patchChannelRequest: { header: "Unexpected change" },
        }),
        statusIs(403),
      );
    const renamed = await channels.patchChannelRaw({
      channelId,
      patchChannelRequest: { header: "Next week" },
    });
    assert.equal(renamed.raw.status, 200);
    const changed = await renamed.value();
    assert.deepEqual(
      [changed.id, changed.header, changed.purpose, changed.name],
      [channelId, "Next week", input.purpose, name],
    );
    const cleared = await channels.patchChannel({
      channelId,
      patchChannelRequest: { purpose: "" },
    });
    assert.deepEqual(
      [cleared.id, cleared.purpose, cleared.header],
      [channelId, "", "Next week"],
    );
    const saved = (
      await channels.getChannelsForTeamForUser({ teamId, userId: "me" })
    ).find((c) => c.id === channelId);
    assert.deepEqual(
      [
        saved?.teamId,
        saved?.type,
        saved?.name,
        saved?.displayName,
        saved?.header,
        saved?.purpose,
      ],
      [teamId, type, name, input.displayName, "Next week", ""],
    );
  }
  console.log(
    `Mattermost ${version} verified public and private channel creation, creator membership, partial changes and refusal to edit another member’s private channel.`,
  );
}
