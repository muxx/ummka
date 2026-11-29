import assert from "node:assert/strict";
import { groupConversationNavigation } from "../../../src/channels/group-conversation-navigation.ts";
import { namedChannelNavigation } from "../../../src/channels/named-channel-navigation.ts";
import { openPostNavigation } from "../../../src/channels/post-navigation.ts";
import { accountChannelJoinRequests } from "../../../src/mattermost/account-channel-join-request.ts";
import {
  readFileAnchor,
  readPostAnchor,
} from "../../../src/mattermost/message-anchors.ts";
import {
  readGroupLinkDestination,
  readNamedChannelDestination,
} from "../../../src/mattermost/named-channel-destination.ts";
import {
  changeOwnMembership,
  type MembershipChange,
  type MembershipTarget,
} from "../../../src/mattermost/own-membership.ts";
import { readPostDestination } from "../../../src/mattermost/post-destination.ts";
import {
  ChannelsApi,
  type Configuration,
  FilesApi,
  PostsApi,
  TeamsApi,
} from "../../../vendor/mattermost/index.js";
import { expectedNavigationPost } from "./search-target.ts";

function viewerAccount(viewer: Configuration, userId: string) {
  const posts = new PostsApi(viewer),
    files = new FilesApi(viewer);
  return {
    ...accountChannelJoinRequests(viewer, userId, (work) => work()),
    readFileAnchor: (id: string) => readFileAnchor(files, id),
    readPostAnchor: (id: string) => readPostAnchor(posts, id),
    readPostDestination: (id: string) => readPostDestination(posts, id),
    changeOwnMembership: (target: MembershipTarget, change: MembershipChange) =>
      changeOwnMembership(viewer, userId, target, change),
  };
}

export async function checkRequestLink(
  viewer: Configuration,
  userId: string,
  teamSlug: string,
  roomSlug: string,
  version: string,
) {
  const signal = new AbortController().signal;
  const read = async (signal: AbortSignal) => ({
    ...(await readNamedChannelDestination(
      viewer,
      userId,
      teamSlug,
      roomSlug,
      signal,
    )),
    postId: null,
  });
  const found = await read(signal);
  if (version === "10.10.1") {
    assert.equal(found.kind, "unavailable");
    return;
  }
  assert.ok(found.kind === "channel");
  const route = namedChannelNavigation(
    viewerAccount(viewer, userId),
    null,
    read,
  );
  const empty = await route.inspect(signal);
  assert.ok(empty.kind === "requestAccess" && empty.pending === null);
  const first = await route.changeRequest(
    { kind: "submit", message: "Request from a conversation link" },
    signal,
  );
  assert.ok(first.kind === "requestAccess" && first.pending);
  const reopened = namedChannelNavigation(
    viewerAccount(viewer, userId),
    null,
    read,
  );
  const pending = await reopened.inspect(signal);
  assert.deepEqual(pending, first);
  const stale = await reopened.changeRequest(
    { kind: "withdraw", requestId: "s".repeat(26) },
    signal,
  );
  assert.deepEqual(stale, first);
  const withdrawn = await reopened.changeRequest(
    { kind: "withdraw", requestId: first.pending.id },
    signal,
  );
  assert.deepEqual(withdrawn, { ...empty, withdrawn: true });
  assert.deepEqual(await reopened.inspect(signal), empty);
  console.log(
    `Mattermost ${version} verified submitting, reopening and withdrawing the same private channel request through its named link.`,
  );
}

export async function checkJoinPostTarget(
  owner: Configuration,
  viewer: Configuration,
  userId: string,
  teamId: string,
  channelId: string,
  otherTeamId: string,
) {
  const created = await new PostsApi(owner).createPost({
    createPostRequest: { channelId, message: "Synthetic navigation check" },
  });
  assert.ok(created.id);
  const channels = new ChannelsApi(viewer);
  const observedTeams: string[] = [];
  const account = {
    ...viewerAccount(viewer, userId),
    changeOwnMembership: (
      target: MembershipTarget & { teamId?: string },
      change: MembershipChange,
    ) => {
      if (target.kind === "channel" && change === "join") {
        assert.equal(target.teamId, teamId);
        observedTeams.push(target.teamId);
      }
      return changeOwnMembership(viewer, userId, target, change);
    },
  };
  const member = async (scope: string, room: string) =>
    (
      await channels.getChannelMembersForUser({ userId: "me", teamId: scope })
    ).some((row) => row.channelId === room);
  assert.equal(await member(teamId, channelId), false);
  const navigation = openPostNavigation(
    account,
    { kind: "post", id: created.id },
    teamId,
    async () => {
      throw Error("Unexpected consent for a public channel in the joined team");
    },
  );
  const first = navigation.open();
  assert.equal(navigation.open(), first);
  assert.deepEqual(await first, {
    target: {
      kind: "ready",
      postId: created.id,
      channelId,
      teamId,
      rootId: null,
      post: expectedNavigationPost(created),
    },
    joined: [{ kind: "channel", id: channelId }],
  });
  assert.equal(await member(teamId, channelId), true);
  assert.deepEqual(observedTeams, [teamId]);
  assert.deepEqual(
    await account.changeOwnMembership(
      { kind: "channel", id: channelId },
      "leave",
    ),
    { kind: "applied" },
  );
  assert.equal(await member(teamId, channelId), false);

  const teams = new TeamsApi(viewer);
  const [ownTeams, channelRow] = await Promise.all([
    teams.getTeamsForUser({ userId: "me" }),
    new ChannelsApi(owner).getChannel({ channelId }),
  ]);
  const teamRow = ownTeams.find((row) => row.id === teamId);
  assert.ok(teamRow?.name && channelRow.name);
  function namedSource(team: string, room: string, postId: string | null) {
    const inspect = async (signal?: AbortSignal) => ({
      ...(await readNamedChannelDestination(
        viewer,
        userId,
        team,
        room,
        signal,
      )),
      postId,
    });
    return namedChannelNavigation(account, postId, inspect);
  }
  for (const postId of [null, created.id]) {
    const source = namedSource(teamRow.name, channelRow.name, postId);
    const namedRoute = openPostNavigation(account, source, teamId, async () => {
      throw Error("Unexpected consent for a named public channel");
    });
    try {
      assert.deepEqual(await namedRoute.open(), {
        target: postId
          ? {
              kind: "ready",
              postId,
              teamId,
              channelId,
              rootId: null,
              post: expectedNavigationPost(created),
            }
          : { kind: "channelReady", teamId, channelId },
        joined: [{ kind: "channel", id: channelId }],
      });
      assert.equal(await member(teamId, channelId), true);
    } finally {
      namedRoute.close();
    }
    assert.deepEqual(
      await account.changeOwnMembership(
        { kind: "channel", id: channelId },
        "leave",
      ),
      { kind: "applied" },
    );
    assert.equal(await member(teamId, channelId), false);
  }

  const joinedTeam = async () =>
    (await teams.getTeamsForUser({ userId: "me" })).some(
      (row) => row.id === otherTeamId,
    );
  assert.equal(await joinedTeam(), false);
  const rooms = await new ChannelsApi(owner).getChannelsForTeamForUser({
    teamId: otherTeamId,
    userId: "me",
  });
  const defaultRoom = rooms.find((row) => row.name === "town-square");
  assert.ok(defaultRoom?.id);
  const otherTeam = (
    await new TeamsApi(owner).getTeamsForUser({ userId: "me" })
  ).find((row) => row.id === otherTeamId);
  assert.ok(otherTeam?.name && defaultRoom.name);
  for (const approve of [false, true]) {
    const source = namedSource(otherTeam.name, defaultRoom.name, null);
    let asked = 0;
    const route = openPostNavigation(
      account,
      source,
      teamId,
      async (request) => {
        asked++;
        assert.equal(request.kind, "joinTeam");
        assert.equal(request.team.id, otherTeamId);
        assert.equal(request.channel, null);
        return approve;
      },
    );
    assert.deepEqual(
      await route.open(),
      approve
        ? {
            target: {
              kind: "channelReady",
              teamId: otherTeamId,
              channelId: defaultRoom.id,
            },
            joined: [{ kind: "team", id: otherTeamId }],
          }
        : { target: { kind: "cancelled" }, joined: [] },
    );
    route.close();
    assert.equal(asked, 1);
    assert.equal(await joinedTeam(), approve);
  }
  assert.deepEqual(
    await account.changeOwnMembership(
      { kind: "team", id: otherTeamId },
      "leave",
    ),
    { kind: "applied" },
  );
  assert.equal(await joinedTeam(), false);
  const destinationPost = await new PostsApi(owner).createPost({
    createPostRequest: {
      channelId: defaultRoom.id,
      message: "Synthetic team navigation check",
    },
  });
  assert.ok(destinationPost.id);
  const source = { kind: "post", id: destinationPost.id } as const;
  for (const approve of [false, true]) {
    let asked = 0;
    const attempt = openPostNavigation(
      account,
      source,
      teamId,
      async (request) => {
        asked++;
        assert.equal(request.kind, "joinTeam");
        assert.equal(request.team.id, otherTeamId);
        assert.equal(request.channel?.id, defaultRoom.id);
        return approve;
      },
    );
    const result = await attempt.open();
    assert.equal(asked, 1);
    assert.deepEqual(
      result,
      approve
        ? {
            target: {
              kind: "ready",
              postId: destinationPost.id,
              rootId: null,
              post: expectedNavigationPost(destinationPost),
              teamId: otherTeamId,
              channelId: defaultRoom.id,
            },
            joined: [{ kind: "team", id: otherTeamId }],
          }
        : { target: { kind: "cancelled" }, joined: [] },
    );
    assert.equal(await joinedTeam(), approve);
    if (approve) assert.equal(await member(otherTeamId, defaultRoom.id), true);
  }
  assert.deepEqual(
    await account.changeOwnMembership(
      { kind: "team", id: otherTeamId },
      "leave",
    ),
    { kind: "applied" },
  );
  assert.equal(await joinedTeam(), false);
}

export async function checkGroupLink(
  viewer: Configuration,
  viewerId: string,
  team: { id: string; name: string },
  group: { id: string; name: string },
  reply: string,
  root: string,
  foreign: string,
) {
  const account = {
    ...viewerAccount(viewer, viewerId),
    readGroupLinkDestination: (
      teamName: string,
      name: string,
      id?: string,
      signal?: AbortSignal,
    ) => readGroupLinkDestination(viewer, viewerId, teamName, name, id, signal),
  };
  const inspect = (id: string | null) =>
    groupConversationNavigation(
      account,
      team.name,
      group.name,
      id,
      {},
    ).inspectDestination(new AbortController().signal);
  assert.deepEqual(await inspect(null), {
    kind: "channelReady",
    teamId: team.id,
    channelId: group.id,
  });
  const target = await inspect(reply);
  assert.ok(
    target.kind === "ready" &&
      target.teamId === team.id &&
      target.channelId === group.id &&
      target.rootId === root &&
      target.postId === reply,
  );
  assert.deepEqual(await inspect(foreign), { kind: "unavailable" });
}
