import assert from "node:assert/strict";
import { accountFollowedThreads } from "../../../src/mattermost/account-followed-threads.ts";
import { prepareDesktopPost } from "../../../src/mattermost/desktop-post.ts";
import { accountDesktopUnread } from "../../../src/mattermost/desktop-unread.ts";
import {
  ChannelsApi,
  type Configuration,
  PostsApi,
} from "../../../vendor/mattermost/index.js";

export async function checkMacNotifications(
  writer: Configuration,
  reader: Configuration,
  userId: string,
  username: string,
  teamId: string,
) {
  const channels = new ChannelsApi(writer);
  const channel = await channels.createChannel({
    createChannelRequest: {
      teamId,
      name: "dev-test-group",
      displayName: "Mac notifications",
      type: "P",
    },
  });
  assert.ok(channel.id);
  const channelId = channel.id;
  await channels.addChannelMember({
    channelId,
    addChannelMemberRequest: { userId },
  });
  const signed = new ChannelsApi(reader);
  const view = () =>
    signed.viewChannel({ userId: "me", viewChannelRequest: { channelId } });
  await view();
  const threads = accountFollowedThreads(reader, (work) => work());
  const unread = accountDesktopUnread(reader, userId, threads);
  const signal = new AbortController().signal;
  await unread.read(null, signal);
  const delta = { channels: [channelId], threads: false };
  const before = await unread.read(delta, signal);
  const message = "@" + username + " macOS delivery";
  const post = await new PostsApi(writer).createPost({
    createPostRequest: { channelId, message },
  });
  assert.ok(post.id);
  const after = await unread.read(delta, signal);
  assert.equal(after.mentions, before.mentions + 1);
  const change = {
    kind: "created",
    channelId,
    postId: post.id,
    rootId: null,
    audience: { mentioned: true, following: false },
    notification: {},
  } as const;
  const card = await prepareDesktopPost(
    reader,
    userId,
    change,
    "en",
    await unread.context(channelId, signal),
    signal,
  );
  assert.equal(card?.postId, post.id);
  assert.ok(card?.body.includes("macOS delivery"));
  const membership = { channelId, userId: "me" };
  await signed.updateChannelNotifyProps({
    ...membership,
    channelNotifyProps: { markUnread: "mention" },
  });
  assert.ok((await unread.read(delta, signal)).mentions < after.mentions);
  await signed.updateChannelNotifyProps({
    ...membership,
    channelNotifyProps: { markUnread: "all" },
  });
  assert.equal((await unread.read(delta, signal)).mentions, after.mentions);
  await view();
  const final = await unread.read(delta, signal);
  const member = await signed.getChannelMember({ channelId, userId: "me" });
  assert.equal(member.mentionCount, 0);
  assert.equal(member.mentionCountRoot, 0);
  assert.ok(final.mentions < after.mentions);
  assert.equal(final.mentions, (await unread.read(null, signal)).mentions);
  assert.equal(
    await prepareDesktopPost(
      reader,
      userId,
      change,
      "en",
      await unread.context(channelId, signal),
      signal,
    ),
    undefined,
  );
  await new PostsApi(writer).createPost({
    createPostRequest: { channelId, message },
  });
  const beforeArchive = await unread.read(delta, signal);
  assert.equal(beforeArchive.mentions, final.mentions + 1);
  await channels.deleteChannel({ channelId });
  assert.equal((await unread.read(delta, signal)).mentions, final.mentions);
}
