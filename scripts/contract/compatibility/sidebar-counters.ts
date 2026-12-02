import assert from "node:assert/strict";
import { accountChannelReadState } from "../../../src/mattermost/account-channel-read-state.ts";
import { loadTeamDirectory } from "../../../src/mattermost/navigation-data.ts";
import { projectTeamSidebar } from "../../../src/mattermost/team-sidebar.ts";
import {
  ChannelsApi,
  Configuration,
  PostsApi,
  ResponseError,
} from "../../../vendor/mattermost/index.js";

export async function checkSidebarCounters(
  session: Configuration,
  userId: string,
  teamId: string,
  channelId: string,
  username: string,
  post: (
    text: string,
    rootId?: string,
  ) => Promise<{ id: string; create_at: number }>,
  otherChannelId: string,
  prepareBulkRead: () => Promise<unknown>,
) {
  async function counts() {
    const directory = await loadTeamDirectory(session, userId, teamId);
    const row = projectTeamSidebar(directory).channels.find(
      (item) => item.id === channelId,
    );
    assert.ok(row);
    const {
      totalMsgCount: total,
      totalMsgCountRoot: roots,
      lastPostAt: last,
      lastRootPostAt: lastRoot,
    } = row;
    const {
      msgCount: seen,
      msgCountRoot: seenRoots,
      mentionCount: mentions,
      mentionCountRoot: rootMentions,
      urgentMentionCount: urgent,
    } = row;
    assert.ok(
      total !== null && roots !== null && last !== null && lastRoot !== null,
    );
    assert.ok(
      seen !== null &&
        seenRoots !== null &&
        mentions !== null &&
        rootMentions !== null &&
        urgent !== null,
    );
    return {
      total,
      roots,
      last,
      lastRoot,
      seen,
      seenRoots,
      mentions,
      rootMentions,
      urgent,
    };
  }
  const api = new ChannelsApi(session);
  const getOwn = () => api.getChannelMember({ channelId, userId: "me" });
  const member = await getOwn();
  assert.deepEqual(member, await api.getChannelMember({ channelId, userId }));
  assert.equal(member.channelId, channelId);
  assert.equal(member.userId, userId);
  const older = await post("Older than the requested window");
  const predecessor = await post("Already read context for the unread window");
  const baseline = await counts();
  assert.equal(member.msgCount, baseline.seen);
  const root = await post(`Root mention @${username}`);
  const withRoot = await counts();
  assert.deepEqual(withRoot, {
    ...baseline,
    total: baseline.total + 1,
    roots: baseline.roots + 1,
    last: root.create_at,
    lastRoot: root.create_at,
    mentions: baseline.mentions + 1,
    rootMentions: baseline.rootMentions + 1,
  });
  const reply = await post(`Reply mention @${username}`, root.id);
  const withReply = await counts();
  assert.deepEqual(withReply, {
    ...withRoot,
    total: withRoot.total + 1,
    last: reply.create_at,
    mentions: withRoot.mentions + 1,
  });
  const single = {
    userId: "me",
    viewChannelRequest: { channelId, collapsedThreadsSupported: true },
  };
  const views = accountChannelReadState(session, userId, (run) => run());
  const result = await views.viewChannel(channelId);
  const viewedTime = result[channelId];
  assert.deepEqual(await views.viewChannel(null), {});
  assert.ok(
    typeof viewedTime === "number" &&
      Number.isSafeInteger(viewedTime) &&
      viewedTime > 0,
  );

  const viewed = await counts();
  assert.deepEqual(viewed, {
    ...withReply,
    seen: withReply.total,
    seenRoots: withReply.roots,
    mentions: 0,
    rootMentions: 0,
    urgent: 0,
  });
  const nextRoot = await post("First root after the unread reply");
  const newest = await post("Root beyond the collapsed window");
  const unread = await views.markPostUnread(channelId, root.id);
  const marked = await counts();
  const markedMember = await getOwn();
  assert.equal(markedMember.lastViewedAt, unread.lastViewedAt);
  assert.equal(markedMember.msgCount, marked.seen);
  assert.equal(markedMember.msgCountRoot, marked.seenRoots);
  assert.equal(markedMember.mentionCount, marked.mentions);
  assert.equal(markedMember.mentionCountRoot, marked.rootMentions);
  assert.equal(markedMember.urgentMentionCount, marked.urgent);
  assert.equal(unread.teamId, teamId);
  assert.equal(unread.userId, userId);
  assert.equal(unread.channelId, channelId);
  assert.ok(
    typeof unread.lastViewedAt === "number" &&
      unread.lastViewedAt <= root.create_at,
  );
  assert.equal(unread.msgCount, marked.seen);
  assert.equal(unread.msgCountRoot, marked.seenRoots);
  assert.equal(unread.mentionCount, marked.mentions);
  assert.equal(unread.mentionCountRoot, marked.rootMentions);
  assert.equal(unread.urgentMentionCount, marked.urgent);
  assert.ok(marked.seen < marked.total && marked.rootMentions > 0);
  const posts = new PostsApi(session);
  const query = {
    userId: "me",
    channelId,
    limitBefore: 1,
    limitAfter: 2,
    skipFetchThreads: true,
  };
  const flat = await posts.getPostsAroundLastUnread(query);
  const collapsed = await posts.getPostsAroundLastUnread({
    ...query,
    collapsedThreads: true,
  });
  assert.deepEqual(flat.order, [reply.id, root.id, predecessor.id]);
  assert.equal(flat.prevPostId, older.id);
  assert.equal(flat.nextPostId, nextRoot.id);
  assert.equal(flat.posts?.[root.id]?.channelId, channelId);
  assert.deepEqual(collapsed.order, [nextRoot.id, root.id, predecessor.id]);
  assert.equal(collapsed.prevPostId, older.id);
  assert.equal(collapsed.nextPostId, newest.id);
  assert.deepEqual(await getOwn(), markedMember);
  await assert.rejects(
    posts.getPostsAroundLastUnread({ ...query, limitAfter: 0 }),
    (error: unknown) =>
      error instanceof ResponseError && error.response.status === 400,
  );
  assert.equal((await getOwn()).lastViewedAt, markedMember.lastViewedAt);
  await prepareBulkRead();
  const batch = { userId: "me", requestBody: [channelId, otherChannelId] };
  const missing = "z".repeat(26);
  const bulk = await views.markChannelsRead([...batch.requestBody, missing]);
  assert.deepEqual(new Set(Object.keys(bulk)), new Set(batch.requestBody));
  for (const id of batch.requestBody) {
    const time = bulk[id];
    assert.ok(
      typeof time === "number" && Number.isSafeInteger(time) && time > 0,
    );
  }
  const read = await counts();
  assert.equal(read.seen, read.total);
  await assert.rejects(
    api.markChannelsReadForUser({ ...batch, requestBody: [] }),
    (err: unknown) =>
      err instanceof ResponseError && err.response.status === 400,
  );
  const anonymous = new ChannelsApi(
    new Configuration({ basePath: session.basePath }),
  );
  await assert.rejects(
    anonymous.viewChannel(single),
    (err: unknown) =>
      err instanceof ResponseError && err.response.status === 401,
  );
}
