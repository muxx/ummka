import assert from "node:assert/strict";
import { readChannelMemberCandidates } from "../../../src/mattermost/channel-member-directory.ts";
import { changeChannelMember } from "../../../src/mattermost/channel-membership-write.ts";
import { readOwnChannelMembership } from "../../../src/mattermost/own-channel-membership.ts";
import {
  ChannelsApi,
  Configuration,
  PostsApi,
  ResponseError,
  UsersApi,
} from "../../../vendor/mattermost/index.js";
import { type FixtureFrame, resumeUntil, subscribe } from "./event-stream.ts";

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
  const candidateRoom = await room("candidates", "O");
  const privateRoom = await room("private", "P");
  const control = await room("control", "O");
  const config = (user: Member) =>
    new Configuration({
      basePath: base,
      accessToken: user.token,
    });
  const api = (user: Member) => new ChannelsApi(config(user));
  const directory = new UsersApi(config(observer));
  const candidates = {
    inTeam: teamId,
    notInChannel: candidateRoom,
    perPage: 1,
  };
  const firstPage = await directory.getUsers({ ...candidates, page: 0 });
  assert.ok(firstPage[0]?.id);
  const nextPage = await directory.getUsers({
    ...candidates,
    page: 1,
    cursorId: firstPage[0].id,
  });
  assert.ok(nextPage[0]?.id);
  assert.notEqual(nextPage[0].id, firstPage[0].id);
  assert.deepEqual(
    nextPage,
    await directory.getUsers({ ...candidates, page: 1 }),
  );
  console.log(
    `Mattermost ${version} verified candidate offset paging with the signed cursor parameter.`,
  );

  await api(subject).addChannelMember({
    channelId: control,
    addChannelMemberRequest: { userId: subject.id },
  });
  const address = { channelId: control, userId: subject.id };
  const membership = () => api(observer).getChannelMember(address);
  const explicitRole = "fixture_channel_member";
  const setupRoles = await fetch(
    `${base}/api/v4/channels/${control}/members/${subject.id}/roles`,
    {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${observer.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ roles: `channel_user ${explicitRole}` }),
    },
  );
  assert.equal(setupRoles.status, 200);
  assert.equal((await setupRoles.json()).status, "OK");
  const initial = await membership();
  assert.equal(initial.schemeUser, true);
  assert.equal(initial.schemeAdmin, false);
  assert.equal(initial.explicitRoles, explicitRole);
  const roles = (schemeAdmin: boolean) => ({
    ...address,
    updateChannelMemberSchemeRolesRequest: { schemeUser: true, schemeAdmin },
  });
  await assert.rejects(
    api(subject).updateChannelMemberSchemeRoles(roles(true)),
    (error) => error instanceof ResponseError && error.response.status === 403,
  );
  const denied = await membership();
  assert.equal(denied.schemeUser, initial.schemeUser);
  assert.equal(denied.schemeGuest, initial.schemeGuest);
  assert.equal(denied.schemeAdmin, initial.schemeAdmin);
  assert.equal(denied.explicitRoles, initial.explicitRoles);
  for (const schemeAdmin of [true, false]) {
    const confirmation = await api(observer).updateChannelMemberSchemeRolesRaw(
      roles(schemeAdmin),
    );
    assert.equal(confirmation.raw.status, 200);
    assert.equal((await confirmation.value()).status, "OK");
    const updated = await membership();
    assert.equal(updated.schemeUser, true);
    assert.equal(updated.schemeAdmin, schemeAdmin);
    assert.equal(updated.explicitRoles, initial.explicitRoles);
  }
  console.log(
    `Mattermost ${version} verified promotion, demotion and refusal to change channel roles without permission.`,
  );
  const query = { kind: "page" as const, page: 0 };
  const membershipCandidates = () =>
    readChannelMemberCandidates(config(observer), teamId, candidateRoom, query);
  const target = { channelId: candidateRoom, userId: subject.id };
  assert.ok(
    (await membershipCandidates()).profiles.some(({ id }) => id === subject.id),
  );
  assert.deepEqual(
    await changeChannelMember(api(observer), observer.id, target, {
      kind: "add",
    }),
    { kind: "applied" },
  );
  assert.ok(
    !(await membershipCandidates()).profiles.some(
      ({ id }) => id === subject.id,
    ),
  );
  assert.deepEqual(
    await changeChannelMember(api(observer), observer.id, target, {
      kind: "role",
      admin: true,
    }),
    { kind: "applied" },
  );
  assert.equal(
    (await api(observer).getChannelMember(target)).schemeAdmin,
    true,
  );
  assert.deepEqual(
    await changeChannelMember(api(observer), observer.id, target, {
      kind: "remove",
    }),
    { kind: "applied" },
  );
  assert.ok(
    (await membershipCandidates()).profiles.some(({ id }) => id === subject.id),
  );
  console.log(
    `Mattermost ${version} verified signed candidate scope and channel member writes.`,
  );
  // Events from the candidate-directory writes can still be in transit at
  // socket startup. Observe a fresh channel for the ordered membership checks.
  const open = await room("open", "O");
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

  async function checkReplayedRemoval() {
    const { id: postId } = await new PostsApi(config(observer)).createPost({
      createPostRequest: {
        channelId: privateRoom,
        message: "The membership event still needs verification",
      },
    });
    assert.ok(postId);
    const delayed = subscribe(base, subject.token, "", 0);
    let queue: string;
    try {
      const hello = await delayed.until((frame) => frame.event === "hello");
      assert.ok(hello.data?.connection_id);
      queue = hello.data.connection_id;
    } finally {
      await delayed.close();
    }

    await check(privateRoom, observer, "user_removed");
    const member = () =>
      api(subject).getChannelMember({ channelId: privateRoom, userId: "me" });
    const posts = new PostsApi(config(subject));
    const history = () =>
      posts.getPostsForChannel({
        channelId: privateRoom,
        page: 0,
        perPage: 60,
      });
    for (const read of [member, history]) {
      try {
        await read();
        assert.fail("Removed account still read the private channel");
      } catch (error) {
        assert(error instanceof ResponseError);
        assert.equal(error.response.status, 403);
        assert.equal(
          (await error.response.json()).id,
          "api.context.permissions.app_error",
        );
      }
    }
    await check(privateRoom, observer, "user_added");

    const { stream: replay } = await resumeUntil(
      base,
      subject.token,
      queue,
      delayed.nextSequence,
      (frame) =>
        frame.event === "user_removed" &&
        frame.data?.channel_id === privateRoom &&
        frame.broadcast?.user_id === subject.id,
    );
    try {
      const current = await member();
      assert.deepEqual(
        [current.channelId, current.userId],
        [privateRoom, subject.id],
      );
      assert.equal(
        await readOwnChannelMembership(
          config(subject),
          subject.id,
          teamId,
          privateRoom,
        ),
        "member",
      );
      assert((await history()).order?.includes(postId));
      await replay.until(
        (frame) =>
          frame.event === "user_added" &&
          frame.broadcast?.channel_id === privateRoom &&
          frame.broadcast.user_id === subject.id,
      );
    } finally {
      await replay.close();
    }
    console.log(
      `Mattermost ${version} replayed removal before a new invitation, while the signed member could already read the restored membership and original post.`,
    );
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
    await checkReplayedRemoval();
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
    `Mattermost ${version} verified 20 personal and channel membership events for two ordinary users and no event from a denied private join.`,
  );
}
