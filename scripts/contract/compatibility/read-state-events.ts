import assert from "node:assert/strict";
import {
  ChannelsApi,
  Configuration,
  PostsApi,
  ThreadsApi,
} from "../../../vendor/mattermost/index.js";
import { type FixtureFrame, subscribe } from "./event-stream.ts";

export async function checkReadStateEvents(
  base: string,
  version: string,
  adminToken: string,
  owner: { id: string; token: string; secondToken: string },
  peerToken: string,
  teamId: string,
  channelId: string,
  directId: string,
) {
  const config = new Configuration({
    basePath: base,
    accessToken: owner.token,
  });
  const channels = new ChannelsApi(config),
    threads = new ThreadsApi(config),
    posts = new PostsApi(config);
  const peer = new PostsApi(
    new Configuration({ basePath: base, accessToken: peerToken }),
  );
  async function send(room: string, message: string, rootId?: string) {
    const post = await peer.createPost({
      createPostRequest: { channelId: room, message, rootId },
    });
    assert.ok(post.id);
    return post.id;
  }
  const root = await send(channelId, "Personal read event fixture");
  const replyId = await send(
    channelId,
    "Reply for a personal read receipt",
    root,
  );
  await send(directId, "A second unread channel");
  const thread = { userId: "me", teamId, threadId: root };
  await threads.startFollowingThread(thread);
  const headers = {
    Authorization: "Bearer " + adminToken,
    "Content-Type": "application/json",
  };
  const current = await fetch(base + "/api/v4/config", { headers });
  assert.equal(current.status, 200);
  const previous = (await current.json()).ServiceSettings
    .EnableChannelViewedMessages;
  assert.equal(typeof previous, "boolean");
  async function enable(enabled: boolean) {
    const response = await fetch(base + "/api/v4/config/patch", {
      method: "PUT",
      headers,
      body: JSON.stringify({
        ServiceSettings: { EnableChannelViewedMessages: enabled },
      }),
    });
    assert.equal(response.status, 200);
    assert.equal(
      (await response.json()).ServiceSettings.EnableChannelViewedMessages,
      enabled,
    );
  }
  const sockets = [owner.token, owner.secondToken, peerToken].map((token) =>
    subscribe(base, token, "", 0),
  );
  async function throughPost() {
    const marker = await send(channelId, "Personal read event boundary");
    return Promise.all(
      sockets.map(async (socket) => {
        const events: FixtureFrame[] = [];
        await socket.until((frame) => {
          if (
            frame.event &&
            [
              "post_unread",
              "multiple_channels_viewed",
              "thread_read_changed",
            ].includes(frame.event)
          )
            events.push(frame);
          return (
            frame.event === "posted" &&
            typeof frame.data?.post === "string" &&
            JSON.parse(frame.data.post).id === marker
          );
        });
        return events;
      }),
    );
  }
  try {
    await Promise.all(
      sockets.map((socket) => socket.until((frame) => frame.event === "hello")),
    );
    await enable(true);
    const unread = await posts.setPostUnread({
      userId: "me",
      postId: root,
      setPostUnreadRequest: { collapsedThreadsSupported: true },
    });
    const marked = await threads.setThreadUnreadByPostId({
      ...thread,
      postId: replyId,
    });
    const view = await channels.viewChannel({
      userId: "me",
      viewChannelRequest: {
        channelId,
        prevChannelId: directId,
        collapsedThreadsSupported: false,
      },
    });
    await threads.updateThreadsReadForUser({ teamId, userId: "me" });
    const [first, second, neighbor] = await throughPost();
    assert.ok(neighbor.every((frame) => frame.broadcast?.user_id !== owner.id));
    const relevant = (rows: FixtureFrame[]) =>
      rows.map(({ event, broadcast, data }) => ({ event, broadcast, data }));
    assert.deepEqual(relevant(first), relevant(second));
    assert.ok(first.every((frame) => frame.broadcast?.user_id === owner.id));
    const post = first.find((frame) => frame.event === "post_unread");
    assert.equal(post?.broadcast?.channel_id, channelId);
    assert.deepEqual(post?.data, {
      post_id: root,
      last_viewed_at: unread.lastViewedAt,
      msg_count: unread.msgCount,
      msg_count_root: unread.msgCountRoot,
      mention_count: unread.mentionCount,
      mention_count_root: unread.mentionCountRoot,
      urgent_mention_count: unread.urgentMentionCount,
    });
    const batch = first.find(
      (frame) => frame.event === "multiple_channels_viewed",
    );
    assert.deepEqual(batch?.data?.channel_times, view.lastViewedAtTimes);
    assert.deepEqual(
      Object.keys(batch?.data?.channel_times ?? {}).sort(),
      [channelId, directId].sort(),
    );
    const changes = first.filter(
      (frame) => frame.event === "thread_read_changed",
    );
    const single = changes.find((frame) => frame.data?.thread_id === root);
    assert.equal(single?.data?.channel_id, channelId);
    assert.equal(single?.broadcast?.team_id, teamId);
    assert.equal(single?.data?.timestamp, marked.lastViewedAt);
    assert.equal(single?.data?.unread_replies, marked.unreadReplies);
    assert.equal(single?.data?.unread_mentions, marked.unreadMentions);
    assert.ok(Number.isSafeInteger(single?.data?.previous_unread_mentions));
    assert.ok(Number.isSafeInteger(single?.data?.previous_unread_replies));
    for (const id of [channelId, directId]) {
      const channel = changes.find(
        (frame) => frame.broadcast?.channel_id === id,
      );
      assert.ok(Number.isSafeInteger(channel?.data?.timestamp));
    }
    const team = changes.find(
      (frame) =>
        !frame.data?.thread_id &&
        !frame.broadcast?.channel_id &&
        frame.broadcast?.team_id === teamId,
    );
    assert.deepEqual(team?.data, {});
    await enable(false);
    await channels.viewChannel({
      userId: "me",
      viewChannelRequest: { channelId, collapsedThreadsSupported: true },
    });
    const silent = await throughPost();
    const [origin, otherSession, peerSession] = silent;
    for (const own of [origin, otherSession])
      assert.ok(
        own.every((frame) => frame.event !== "multiple_channels_viewed"),
      );
    // The marker post can advance its author's own channel view.
    assert.ok(
      peerSession.every((frame) => frame.broadcast?.user_id !== owner.id),
    );
  } finally {
    try {
      await Promise.all(sockets.map((socket) => socket.close()));
    } finally {
      await enable(previous);
    }
  }
  console.log(
    `Mattermost ${version} verified read events in two sessions, recipient isolation, channel and team scope, and disabled channel-view broadcasts.`,
  );
}
