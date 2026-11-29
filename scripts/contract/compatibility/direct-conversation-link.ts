import assert from "node:assert/strict";
import { directConversationNavigation } from "../../../src/channels/direct-conversation-navigation.ts";
import {
  type ConversationRecipientTarget,
  readConversationRecipient,
} from "../../../src/mattermost/link-recipient.ts";
import {
  readFileAnchor,
  readPostAnchor,
} from "../../../src/mattermost/message-anchors.ts";
import { readLinkTeamDestination } from "../../../src/mattermost/named-channel-destination.ts";
import { loadTeamDirectory } from "../../../src/mattermost/navigation-data.ts";
import { readPostDestination } from "../../../src/mattermost/post-destination.ts";
import { openRecipientConversation } from "../../../src/mattermost/recipient-conversation.ts";
import {
  type Configuration,
  FilesApi,
  PostsApi,
  UsersApi,
} from "../../../vendor/mattermost/index.js";

type Account = Parameters<typeof directConversationNavigation>[0];
type Peer = { id: string; username: string };

export async function checkDirectConversationLink(
  viewer: Configuration,
  viewerId: string,
  team: { id: string; name: string },
  existing: Peer,
  existingDmId: string,
  rootId: string,
  newPeer: Peer,
  foreignPostId: string,
) {
  const posts = new PostsApi(viewer),
    files = new FilesApi(viewer),
    users = new UsersApi(viewer);
  let opens = 0;
  const bodies: string[] = [];
  const account: Account = {
    readLinkTeamDestination: (name, signal) =>
      readLinkTeamDestination(viewer, viewerId, name, signal),
    readConversationRecipient: (recipient, signal) =>
      readConversationRecipient(
        users,
        recipient,
        async () => ({ profiles: {}, usernames: {} }),
        signal,
      ),
    readTeamDirectory: (id, signal) =>
      loadTeamDirectory(viewer, viewerId, id, signal),
    openRecipientConversation: (ids, signal) => {
      opens++;
      return openRecipientConversation(viewer, viewerId, ids, signal);
    },
    readFileAnchor: (id, signal) => readFileAnchor(files, id, signal),
    readPostAnchor: (id, signal) => {
      bodies.push(id);
      return readPostAnchor(posts, id, signal);
    },
    readPostDestination: (id, signal) => readPostDestination(posts, id, signal),
  };
  const inspect = (
    recipient: ConversationRecipientTarget,
    postId: string | null = null,
    knownId?: string,
  ) =>
    directConversationNavigation(
      account,
      viewerId,
      team.name,
      recipient,
      postId,
      {},
      knownId,
    ).inspectDestination(new AbortController().signal);
  const existingAddress = {
    kind: "username",
    name: existing.username,
  } as const;
  const newAddress = { kind: "user-id", id: newPeer.id } as const;
  const ready = {
    kind: "channelReady",
    teamId: team.id,
    channelId: existingDmId,
  } as const;
  assert.deepEqual(await inspect(existingAddress, null, existingDmId), ready);
  assert.deepEqual(await inspect(newAddress, rootId), { kind: "unavailable" });
  assert.deepEqual(await inspect(existingAddress, foreignPostId), {
    kind: "unavailable",
  });
  assert.deepEqual(bodies, []);
  assert.equal(opens, 0);

  const reply = await posts.createPost({
    createPostRequest: {
      channelId: existingDmId,
      rootId,
      message: "Linked direct reply fixture",
    },
  });
  assert.ok(reply.id);
  const openedReply = await inspect(existingAddress, reply.id, existingDmId);
  assert.ok(openedReply.kind === "ready");
  assert.equal(openedReply.post?.id, reply.id);
  assert.equal(openedReply.postId, reply.id);
  assert.equal(openedReply.rootId, rootId);
  assert.equal(openedReply.channelId, existingDmId);
  assert.deepEqual(bodies, [reply.id]);
  assert.equal(opens, 0);

  const openedNew = await inspect(newAddress);
  assert.ok(openedNew.kind === "channelReady");
  assert.equal(openedNew.teamId, team.id);
  assert.notEqual(openedNew.channelId, existingDmId);
  assert.equal(opens, 1);
  assert.deepEqual(
    await inspect(
      { kind: "username", name: newPeer.username },
      null,
      openedNew.channelId,
    ),
    openedNew,
  );
  assert.equal(opens, 1);
  const self = { kind: "user-id", id: viewerId } as const;
  const selfDm = await inspect(self);
  assert.ok(selfDm.kind === "channelReady");
  assert.notEqual(selfDm.channelId, openedNew.channelId);
  assert.notEqual(selfDm.channelId, existingDmId);
  const afterSelf = opens;
  assert.deepEqual(await inspect(self, null, selfDm.channelId), selfDm);
  assert.equal(opens, afterSelf);
}
