import assert from "node:assert/strict";
import {
  ChannelsApi,
  Configuration,
  ResponseError,
} from "../../../vendor/mattermost/index.js";
import { type FixtureFrame, subscribe } from "./event-stream.ts";

type Member = { id: string; token: string };
type CreateFixture = (
  route: string,
  body: object,
  token?: string,
) => Promise<Response>;

export async function checkChannelMembershipEvents(
  base: string,
  teamId: string,
  subject: Member,
  observer: Member,
  create: CreateFixture,
  version: string,
) {
  async function room(name: string, type: "O" | "P") {
    const response = await create(
      "channels",
      {
        team_id: teamId,
        name: `membership-event-${name}`,
        display_name: `Membership event ${name}`,
        type,
      },
      observer.token,
    );
    const value = await response.json();
    const id: unknown = value.id;
    assert.ok(typeof id === "string" && id.length === 26);
    return id;
  }
  const open = await room("open", "O");
  const privateRoom = await room("private", "P");
  const control = await room("control", "O");
  const api = (user: Member) =>
    new ChannelsApi(
      new Configuration({
        basePath: base,
        accessToken: user.token,
      }),
    );
  await api(subject).addChannelMember({
    channelId: control,
    addChannelMemberRequest: { userId: subject.id },
  });
  const streams = [subject, observer].map((user) =>
    subscribe(base, user.token, "", 0),
  );
  const isRoomChange = (frame: FixtureFrame, channelId: string) =>
    (frame.event === "user_added" || frame.event === "user_removed") &&
    (frame.data?.channel_id === channelId ||
      frame.broadcast?.channel_id === channelId);

  async function check(
    channelId: string,
    actor: Member,
    event: "user_added" | "user_removed",
  ) {
    const added = event === "user_added";
    if (added) {
      const member = await api(actor).addChannelMember({
        channelId,
        addChannelMemberRequest: { userId: subject.id },
      });
      assert.deepEqual(
        [member.channelId, member.userId],
        [channelId, subject.id],
      );
    } else {
      const result = await api(actor).removeUserFromChannel({
        channelId,
        userId: subject.id,
      });
      assert.equal(result.status, "OK");
    }
    // Both streams were open before the write. A recipient must get its own event,
    // not the otherwise similar notification addressed to another member.
    const [personal, shared] = await Promise.all(
      streams.map((stream) =>
        stream.until((frame) => isRoomChange(frame, channelId)),
      ),
    );
    assert.equal(personal.event, event);
    assert.equal(shared.event, event);
    assert.deepEqual(
      [
        personal.broadcast?.user_id,
        personal.broadcast?.channel_id,
        personal.broadcast?.team_id,
      ],
      [subject.id, added ? channelId : "", ""],
    );
    assert.deepEqual(
      [
        shared.broadcast?.user_id,
        shared.broadcast?.channel_id,
        shared.broadcast?.team_id,
      ],
      ["", channelId, ""],
    );
    if (added) {
      assert.deepEqual(personal.data, { user_id: subject.id, team_id: teamId });
      assert.deepEqual(shared.data, personal.data);
    } else {
      assert.deepEqual(personal.data, {
        channel_id: channelId,
        remover_id: actor.id,
      });
      assert.deepEqual(shared.data, {
        user_id: subject.id,
        remover_id: actor.id,
      });
    }
  }
  try {
    await Promise.all(
      streams.map((stream) => stream.until((frame) => frame.event === "hello")),
    );
    await check(open, subject, "user_added");
    await check(open, subject, "user_removed");
    await check(open, observer, "user_added");
    await check(open, observer, "user_removed");
    await check(privateRoom, observer, "user_added");
    await check(privateRoom, subject, "user_removed");
    await check(privateRoom, observer, "user_added");
    await check(privateRoom, observer, "user_removed");
    await assert.rejects(
      api(subject).addChannelMember({
        channelId: privateRoom,
        addChannelMemberRequest: { userId: subject.id },
      }),
      (error) =>
        error instanceof ResponseError && error.response.status === 403,
    );
    const post = await create(
      "posts",
      { channel_id: control, message: "Membership event boundary" },
      observer.token,
    );
    const { id: postId } = await post.json();
    assert.ok(typeof postId === "string" && postId.length === 26);
    await Promise.all(
      streams.map((stream) =>
        stream.until((frame) => {
          assert.equal(isRoomChange(frame, privateRoom), false);
          return (
            frame.event === "posted" &&
            frame.broadcast?.channel_id === control &&
            JSON.parse(frame.data?.post ?? "null")?.id === postId
          );
        }),
      ),
    );
  } finally {
    await Promise.all(streams.map((stream) => stream.close()));
  }
  console.log(
    `Mattermost ${version} verified 16 personal and channel membership events for two ordinary users and no event from a denied private join.`,
  );
}
