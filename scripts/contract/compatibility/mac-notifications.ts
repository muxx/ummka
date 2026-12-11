import assert from "node:assert/strict";
import { accountFollowedThreads } from "../../../src/mattermost/account-followed-threads.ts";
import { prepareDesktopPost } from "../../../src/mattermost/desktop-post.ts";
import { accountDesktopUnread } from "../../../src/mattermost/desktop-unread.ts";
import {
  ChannelsApi,
  type Configuration,
  PostsApi,
  PreferencesApi,
} from "../../../vendor/mattermost/index.js";

import { subscribe } from "./event-stream.ts";

export async function checkMacNotifications(
  writer: Configuration,
  reader: Configuration,
  userId: string,
  username: string,
  teamId: string,
  base: string,
  token: string,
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
  const signed = new ChannelsApi(reader);
  const view = () =>
    signed.viewChannel({ userId: "me", viewChannelRequest: { channelId } });
  const threads = accountFollowedThreads(reader, (work) => work());
  const unread = accountDesktopUnread(reader, userId, threads);
  const signal = new AbortController().signal;
  const delta = { channels: [channelId], threads: false };
  const message = "@" + username + " macOS delivery";
  const stream = subscribe(base, token, "", 0, true);
  let sequence = 0;
  async function awaitMention(postId: string) {
    const event = await stream.until(
      (frame) =>
        frame.event === "posted" &&
        typeof frame.data?.post === "string" &&
        JSON.parse(frame.data.post).id === postId,
    );
    assert.equal(event.data?.should_ack, true);
  }
  async function acknowledge(postId: string, status: string, reason?: string) {
    stream.socket.send(
      JSON.stringify({
        seq: ++sequence,
        action: "posted_notify_ack",
        data: {
          post_id: postId,
          user_agent: "Ummka (macOS contract)",
          status,
          reason,
        },
      }),
    );
    const reply = await stream.until((frame) => frame.seq_reply === sequence);
    assert.equal(reply.status, "OK");
  }
  try {
    await stream.until((frame) => frame.event === "hello");
    await channels.addChannelMember({
      channelId,
      addChannelMemberRequest: { userId },
    });
    // Mattermost increments the implicit mention for the add post before it
    // publishes the event. Clear that mention before measuring our own post.
    await stream.until((frame) => {
      if (frame.event !== "posted" || typeof frame.data?.post !== "string")
        return false;
      const post = JSON.parse(frame.data.post);
      return (
        post.channel_id === channelId &&
        post.type === "system_add_to_channel" &&
        post.props?.addedUserId === userId
      );
    });
    await view();
    await unread.read(null, signal);
    const before = await unread.read(delta, signal);
    const post = await new PostsApi(writer).createPost({
      createPostRequest: { channelId, message },
    });
    assert.ok(post.id);
    await awaitMention(post.id);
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
      "post",
      signal,
    );
    assert.ok(card && typeof card !== "string");
    assert.equal(card.postId, post.id);
    assert.ok(card.body.includes("macOS delivery"));
    await acknowledge(post.id, "success");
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
    const readContext = await unread.context(channelId, signal);
    assert.equal(
      await prepareDesktopPost(
        reader,
        userId,
        change,
        "en",
        readContext,
        "post",
        signal,
      ),
      "already_read",
    );
    const reminder = await prepareDesktopPost(
      reader,
      userId,
      change,
      "en",
      readContext,
      "reminder",
      signal,
    );
    assert.ok(typeof reminder !== "string");
    assert.equal(reminder.postId, post.id);
    assert.ok(reminder.clearOnReadAt > (member.lastViewedAt ?? 0));
    const newer = await new PostsApi(writer).createPost({
      createPostRequest: { channelId, message },
    });
    assert.ok(newer.id);
    await awaitMention(newer.id);
    await acknowledge(newer.id, "not_sent", "too_many_posts");
    const beforeArchive = await unread.read(delta, signal);
    assert.equal(beforeArchive.mentions, final.mentions + 1);
    await channels.deleteChannel({ channelId });
    // A server read started before archival can repopulate its channel-by-ID
    // cache. Use the signed team snapshot to verify archived membership.
    const archived = (
      await signed.getChannelsForTeamForUser({
        userId: "me",
        teamId,
        includeDeleted: true,
      })
    ).find((row) => row.id === channelId);
    assert.ok(archived?.deleteAt && archived.deleteAt > 0);
    assert.equal((await unread.read(null, signal)).mentions, final.mentions);
    const preferences = new PreferencesApi(reader);
    const me = { userId: "me" };
    const mode = {
      userId,
      category: "display_settings",
      name: "collapsed_reply_threads",
      value: "off",
    };
    const previous = (await preferences.getPreferences(me))?.find(
      (row) => row.category === mode.category && row.name === mode.name,
    );
    await preferences.updatePreferences({ ...me, preference: [mode] });
    try {
      const updated = await stream.until(
        (frame) => frame.event === "preferences_changed",
      );
      assert.equal(updated.broadcast?.user_id, userId);
      assert.ok(
        JSON.parse(updated.data?.preferences ?? "[]").some(
          (row: {
            user_id: string;
            category: string;
            name: string;
            value: string;
          }) =>
            row.user_id === userId &&
            row.category === mode.category &&
            row.name === mode.name &&
            row.value === "off",
        ),
      );
    } finally {
      if (previous)
        await preferences.updatePreferences({ ...me, preference: [previous] });
      else await preferences.deletePreferences({ ...me, preference: [mode] });
    }
  } finally {
    await stream.close();
  }
}
