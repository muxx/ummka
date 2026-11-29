import assert from "node:assert/strict";
import { accountTeamChannelChanges } from "../../../src/mattermost/account-team-channel-changes.ts";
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
  const changes = accountTeamChannelChanges(channels, (run, signal) =>
    run(signal ?? new AbortController().signal),
  );
  const viewer = await new UsersApi(creator).getUser({ userId: "me" });
  const peer = await new UsersApi(colleague).getUser({ userId: "me" });
  for (const who of [viewer, peer]) {
    assert.ok(who.id && who.roles);
    const roles = who.roles.split(" ");
    assert.ok(roles.includes("system_user") && !roles.includes("system_admin"));
  }
  assert.notEqual(viewer.id, peer.id);
  for (const type of ["O", "P"] as const) {
    const name = type === "O" ? "release-public" : "release-private";
    const input = {
      name,
      displayName: "Release notes",
      type,
      header: "This week",
      purpose: "Release announcements",
    };
    const create = await changes.createTeamChannel(teamId, input);
    assert.equal(create.kind, "applied");
    const { channelId } = create;
    assert.match(channelId, /^[a-z0-9]{26}$/);
    const own = await channels.getChannelMember({ channelId, userId: "me" });
    assert.deepEqual([own.channelId, own.userId], [channelId, viewer.id]);
    const statusIs = (code: number) => (e: unknown) =>
      e instanceof ResponseError && e.response.status === code;
    const duplicate = await changes.createTeamChannel(teamId, input);
    assert.equal(duplicate.kind, "refused");
    assert.equal(duplicate.refusal.status, 400);
    assert.equal(
      duplicate.refusal.code,
      "store.sql_channel.save_channel.exists.app_error",
    );
    await assert.rejects(
      new ChannelsApi(anonymous).createChannel({
        createChannelRequest: { teamId, ...input },
      }),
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
    assert.deepEqual(
      await changes.patchTeamChannel({ teamId, channelId }, { purpose: "" }),
      { kind: "applied", channelId },
    );
    if (type === "P") {
      const occupied = await changes.patchTeamChannel(
        { teamId, channelId },
        { name: "release-public" },
      );
      assert.equal(occupied.kind, "refused");
      assert.equal(occupied.refusal.status, 400);
      assert.equal(
        occupied.refusal.code,
        "store.sql_channel.save_channel.exists.app_error",
      );
    }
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
    `Mattermost ${version} verified creation and creator membership of both channel types, partial changes, the occupied-address error on creation and patch, and refusal to edit another member’s private channel.`,
  );
}
