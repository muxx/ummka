import assert from "node:assert/strict";
import { accountPostReactions } from "../../../src/mattermost/account-post-reactions.ts";
import { refreshChannelHistory } from "../../../src/mattermost/channel-history-refresh.ts";
import type { ChannelPostChange } from "../../../src/mattermost/channel-post-records.ts";
import { readThreadPage } from "../../../src/mattermost/thread-page.ts";
import {
  Configuration,
  PostListFromJSON,
  PostsApi,
  ReactionsApi,
  ReactionToJSON,
  ResponseError,
} from "../../../vendor/mattermost/index.js";

export async function checkPostReactions(
  base: string,
  token: string,
  session: Configuration,
  userId: string,
  other: { userId: string; token: string },
  channelId: string,
) {
  const posts = new PostsApi(session);
  const reader = new ReactionsApi(session);
  const peer = new ReactionsApi(
    new Configuration({ basePath: base, accessToken: other.token }),
  );
  const post = await posts.createPost({
    createPostRequest: { channelId, message: "Reaction fixture" },
  });
  assert.ok(post.id);
  const postId = post.id;
  const reply = await posts.createPost({
    createPostRequest: {
      channelId,
      rootId: postId,
      message: "Reaction fixture reply",
    },
  });
  assert.ok(reply.id);
  const replyId = reply.id;
  const reads: string[] = [];
  const rawResponses = new Map<string, Response>();
  const observed = new PostsApi(
    new Configuration({
      basePath: base,
      accessToken: token,
      async fetchApi(input, init) {
        const request = new Request(input, init);
        const path = new URL(request.url).pathname;
        reads.push(`${request.method} ${path}`);
        assert.equal(request.headers.get("authorization"), `Bearer ${token}`);
        const response = await fetch(request);
        rawResponses.set(path, response.clone());
        return response;
      },
    }),
  );
  const channelPath = `/api/v4/channels/${channelId}/posts`;
  const threadPath = `/api/v4/posts/${postId}/thread`;
  async function checkHistoryPresence(
    phase: string,
    rootEmoji?: string,
    replyEmoji?: string,
    rootUsers: string[] = [userId],
  ) {
    const before = reads.length;
    rawResponses.clear();
    let published: readonly ChannelPostChange[] = [];
    let transported: readonly ChannelPostChange[] = [];
    assert.deepEqual(
      await refreshChannelHistory(
        observed,
        {
          publishAfterCommit: (operation) => operation(),
          async begin() {
            return 1;
          },
          async store(_load, page) {
            transported = page.changes;
            return {
              kind: "applied",
              confirmed: page.changes.map((change) => change.id),
            };
          },
          async cancel() {
            assert.fail("The signed history was cancelled");
          },
        },
        { kind: "latest", channelId, perPage: 60, collapsedThreads: false },
        undefined,
        (changes) => {
          published = changes;
        },
      ),
      { kind: "applied" },
    );
    assert.deepEqual(transported, published);
    const thread = await readThreadPage(observed, {
      channelId,
      rootId: postId,
      collapsedThreads: true,
      direction: "down",
    });
    assert.equal(thread.kind, "page");
    for (const [surface, path, projected] of [
      ["channel", channelPath, published],
      ["thread", threadPath, [thread.root, ...thread.replies]],
    ] as const) {
      const response = rawResponses.get(path);
      assert.equal(response?.status, 200);
      const raw = await response.json();
      const decoded = PostListFromJSON(raw);
      for (const [kind, id, emoji, users] of [
        ["root", postId, rootEmoji, rootUsers],
        ["reply", replyId, replyEmoji, [userId]],
      ] as const) {
        const label = `${phase} ${surface} ${kind}`;
        const wire = raw.posts[id];
        const model = decoded.posts?.[id];
        const record = projected.find((entry) => entry.id === id);
        assert.ok(wire && model && record, label);
        assert.equal(wire.channel_id, channelId, label);
        assert.equal(wire.root_id, kind === "root" ? "" : postId, label);
        assert.equal(model.rootId, wire.root_id, label);
        assert.equal(
          Object.hasOwn(wire, "has_reactions"),
          Boolean(emoji),
          label,
        );
        assert.equal(wire.has_reactions, emoji ? true : undefined, label);
        const rows = wire.metadata?.reactions;
        if (emoji) {
          assert.equal(rows?.length, users.length, label);
          assert.deepEqual(
            rows.map((row: { user_id: string }) => row.user_id).toSorted(),
            [...users].sort(),
            label,
          );
          for (const row of rows) {
            assert.equal(row.post_id, id, label);
            assert.equal(row.channel_id, channelId, label);
            assert.equal(row.emoji_name, emoji, label);
          }
        } else assert.equal(rows, undefined, label);
        assert.deepEqual(
          model.metadata?.reactions?.map(ReactionToJSON),
          rows,
          label,
        );
        assert.equal(
          model.hasReactions,
          wire.has_reactions,
          `${label} SDK flag`,
        );
        assert.deepEqual(
          "reactions" in record ? record.reactions : undefined,
          model.metadata?.reactions ?? [],
          `${label} application history reactions`,
        );
      }
    }
    assert.deepEqual(reads.slice(before), [
      `GET ${channelPath}`,
      `GET ${threadPath}`,
    ]);
    console.log(
      `Post.hasReactions ${phase}: raw, SDK and application channel/root/reply match (2 GETs)`,
    );
  }
  await checkHistoryPresence("empty");
  const url = `${base}/api/v4/posts/${postId}/reactions`;
  assert.equal((await fetch(url)).status, 401);
  assert.equal(await reader.getReactions({ postId }), null);
  const headers = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  };
  const save = { saveReactionRequest: { userId, postId, emojiName: "+1" } };
  const remove = { userId: "me", postId, emojiName: "+1" };
  const anonymous = new ReactionsApi(new Configuration({ basePath: base }));
  await assert.rejects(
    anonymous.saveReaction(save),
    (error: unknown) =>
      error instanceof ResponseError && error.response.status === 401,
  );
  await assert.rejects(
    anonymous.deleteReaction(remove),
    (error: unknown) =>
      error instanceof ResponseError && error.response.status === 401,
  );
  await assert.rejects(
    reader.saveReaction({
      saveReactionRequest: {
        ...save.saveReactionRequest,
        userId: other.userId,
      },
    }),
    (error: unknown) =>
      error instanceof ResponseError && error.response.status === 403,
  );
  assert.equal(await reader.getReactions({ postId }), null);
  const created = await reader.saveReactionRaw(save);
  assert.equal(created.raw.status, 200);
  const replyReaction = { userId, postId: replyId, emojiName: "tada" };
  await reader.saveReaction({ saveReactionRequest: replyReaction });
  await checkHistoryPresence("added", "+1", "tada");
  await peer.saveReaction({
    saveReactionRequest: { userId: other.userId, postId, emojiName: "+1" },
  });
  await checkHistoryPresence("same emoji by two people", "+1", "tada", [
    userId,
    other.userId,
  ]);
  await peer.deleteReaction({ postId, userId: "me", emojiName: "+1" });

  const rawResponse = await fetch(url, { headers });
  assert.equal(rawResponse.status, 200);
  const raw = await rawResponse.json();
  assert.equal(raw.length, 1);
  const [row] = raw;
  assert.equal(row.user_id, userId);
  assert.equal(row.post_id, postId);
  assert.equal(row.channel_id, channelId);
  assert.equal(row.emoji_name, "+1");
  assert.ok(row.create_at > 0 && row.update_at >= row.create_at);
  assert.equal(row.delete_at, 0);
  assert.equal(row.remote_id, "");
  assert.deepEqual(ReactionToJSON(await created.value()), row);
  const list = await reader.getReactions({ postId });
  assert.deepEqual(list?.map(ReactionToJSON), raw);
  assert.deepEqual(
    (await posts.getPostThread({ postId })).posts?.[
      postId
    ]?.metadata?.reactions?.map(ReactionToJSON),
    raw,
  );
  await reader.saveReaction(save);
  assert.equal((await reader.getReactions({ postId }))?.length, 1);
  for (let attempt = 0; attempt < 2; attempt++) {
    const removed = await reader.deleteReactionRaw(remove);
    assert.equal(removed.raw.status, 200);
    assert.equal((await removed.value()).status, "OK");
    assert.equal(await reader.getReactions({ postId }), null);
  }

  await checkHistoryPresence("root last removed", undefined, "tada");
  await reader.deleteReaction({ ...replyReaction, userId: "me" });
  await checkHistoryPresence("both last removed");

  const account = accountPostReactions(session, userId, (operation) =>
    operation(),
  );
  assert.deepEqual(await account.readPostReactions(postId), []);
  const own = await account.addOwnReaction(postId, "+1");
  assert.equal(own.channelId, channelId);
  // Re-adding the same emoji keeps the original creation time in the stored list.
  assert.deepEqual(await account.readPostReactions(postId), [
    { ...own, createAt: row.create_at },
  ]);
  await account.removeOwnReaction(postId, "+1");
  await account.removeOwnReaction(postId, "+1");
  assert.deepEqual(await account.readPostReactions(postId), []);
}
