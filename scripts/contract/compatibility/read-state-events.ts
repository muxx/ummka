import assert from "node:assert/strict";
import {
  ChannelsApi,
  Configuration,
  PostsApi,
  ThreadsApi,
} from "../../../vendor/mattermost/index.js";
import { type FixtureFrame, resumeUntil, subscribe } from "./event-stream.ts";

export async function checkReadStateEvents(
  base: string,
  version: string,
  adminToken: string,
  owner: { id: string; token: string; secondToken: string },
  peer: { id: string; token: string },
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
  const peerPosts = new PostsApi(
    new Configuration({ basePath: base, accessToken: peer.token }),
  );
  async function send(room: string, message: string, rootId?: string) {
    const post = await peerPosts.createPost({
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
  const sibling = await channels.createChannel({
    createChannelRequest: {
      teamId,
      name: "read-event-sibling",
      displayName: "Read event sibling",
      type: "P",
    },
  });
  assert.ok(sibling.id);
  await channels.addChannelMember({
    channelId: sibling.id,
    addChannelMemberRequest: { userId: peer.id },
  });
  const siblingRoot = await send(
    sibling.id,
    "A separate discussion in the same team",
  );
  const siblingThread = { ...thread, threadId: siblingRoot };
  await threads.startFollowingThread(siblingThread);
  const siblingReply = await send(
    sibling.id,
    "Unread in the sibling channel",
    siblingRoot,
  );
  const siblingMark = await threads.setThreadUnreadByPostId({
    ...siblingThread,
    postId: siblingReply,
  });
  assert.ok((siblingMark.unreadReplies ?? 0) > 0);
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
  const sockets = [owner.token, owner.secondToken, peer.token].map((token) =>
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
    const [hello] = await Promise.all(
      sockets.map((socket) => socket.until((frame) => frame.event === "hello")),
    );
    const queue = hello.data?.connection_id;
    assert.ok(queue);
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
    assert.equal((await threads.getUserThread(thread)).unreadReplies, 0);
    const untouched = await threads.getUserThread(siblingThread);
    assert.deepEqual(
      [
        untouched.id,
        untouched.lastViewedAt,
        untouched.unreadReplies,
        untouched.unreadMentions,
      ],
      [
        siblingRoot,
        siblingMark.lastViewedAt,
        siblingMark.unreadReplies,
        siblingMark.unreadMentions,
      ],
    );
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
    // Resume at the notification itself: the consumer received this frame but
    // did not commit its sequence before disconnecting.
    const expected = await threads.setThreadUnreadByPostId({
      ...thread,
      postId: replyId,
    });
    const addressed = (frame: FixtureFrame) =>
      frame.event === "thread_read_changed" &&
      frame.data?.thread_id === root &&
      frame.data.timestamp === expected.lastViewedAt;
    const pending = await sockets[0].until(addressed);
    assert.equal(pending.broadcast?.user_id, owner.id);
    assert.equal(pending.data?.channel_id, channelId);
    assert.equal(pending.data?.unread_replies, expected.unreadReplies);
    assert.ok(typeof pending.seq === "number");
    await sockets[0].close();
    const { stream, frame } = await resumeUntil(
      base,
      owner.token,
      queue,
      pending.seq,
      addressed,
    );
    try {
      assert.deepEqual(frame, pending);
    } finally {
      await stream.close();
    }
    const previousThread = await threads.getUserThread(thread);
    assert.ok(previousThread.lastReplyAt);
    await threads.updateThreadReadForUser({
      ...thread,
      timestamp: previousThread.lastReplyAt + 1,
    });
    assert.equal((await threads.getUserThread(thread)).unreadReplies, 0);
    const totals = () =>
      threads.getUserThreads({ userId: "me", teamId, totalsOnly: true });
    const before = (await totals()).totalUnreadThreads;
    assert.ok(typeof before === "number");
    const newReply = await send(
      channelId,
      "A new reply in the followed thread",
      root,
    );
    const updated = await sockets[1].until(
      (frame) =>
        frame.event === "thread_updated" &&
        typeof frame.data?.thread === "string" &&
        JSON.parse(frame.data.thread).id === root,
    );
    assert.equal(updated.broadcast?.user_id, owner.id);
    assert.equal(updated.broadcast?.team_id, teamId);
    assert.equal((await threads.getUserThread(thread)).unreadReplies, 1);
    assert.equal((await totals()).totalUnreadThreads, before + 1);
    await peerPosts.deletePost({ postId: newReply });
    const deleted = await sockets[1].until(
      (frame) =>
        frame.event === "post_deleted" &&
        typeof frame.data?.post === "string" &&
        JSON.parse(frame.data.post).id === newReply,
    );
    assert.ok(deleted.data?.post);
    assert.equal(JSON.parse(deleted.data.post).root_id, root);
    assert.equal((await threads.getUserThread(thread)).unreadReplies, 0);
    assert.equal((await totals()).totalUnreadThreads, before);
    for (const following of [false, true]) {
      if (following) await threads.startFollowingThread(thread);
      else await threads.stopFollowingThread(thread);
      const change = await sockets[1].until(
        (frame) =>
          frame.event === "thread_follow_changed" &&
          frame.data?.thread_id === root,
      );
      assert.equal(change.broadcast?.user_id, owner.id);
      assert.equal(change.data?.state, following);
    }
  } finally {
    try {
      await Promise.all(sockets.map((socket) => socket.close()));
    } finally {
      await enable(previous);
    }
  }
  console.log(
    `Mattermost ${version} verified two-session read events, personal event replay, an unchanged unread sibling after a channel read, team scope, and disabled channel-view broadcasts.`,
  );
}
