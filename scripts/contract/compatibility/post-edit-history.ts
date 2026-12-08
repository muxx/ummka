import assert from "node:assert/strict";
import { readPostEditHistory } from "../../../src/mattermost/post-edit-history.ts";
import {
  deletePublishedPost,
  editPublishedPostMessage,
} from "../../../src/mattermost/published-post-mutation.ts";
import {
  type Post,
  type PostsApi,
  ResponseError,
} from "../../../vendor/mattermost/index.js";

export async function checkPostEditHistory(
  author: PostsApi,
  peer: PostsApi,
  anonymous: PostsApi,
  authorId: string,
  channelId: string,
  version: string,
  files: readonly string[],
  moderation: { moderator: PostsApi; moderatorId: string; peerId: string },
) {
  const texts = [
    "history-fixture first version",
    "history-fixture second version",
    "history-fixture replaced file",
    "history-fixture current version",
  ];
  const root = await author.createPost({
    createPostRequest: { channelId, message: "Edit history fixture" },
  });
  assert.ok(root.id);
  const reply = await author.createPost({
    createPostRequest: {
      channelId,
      rootId: root.id,
      message: texts[0],
      fileIds: files.slice(0, 2),
    },
  });
  assert.ok(reply.id);
  const query = { postId: reply.id };
  const target = { id: reply.id, channelId, userId: authorId, rootId: root.id };
  const rootTarget = { ...target, id: root.id, rootId: null };
  const rootMessage = "  **Edited root**\nSecond line  ";
  await author.patchPost({
    postId: root.id,
    patchPostRequest: { props: { fixture_label: true } },
  });
  const editedRoot = await editPublishedPostMessage(
    author,
    authorId,
    rootTarget,
    rootMessage,
  );
  const seenRoot = await peer.getPost({ postId: root.id });
  assert.equal(editedRoot.message, rootMessage);
  assert.equal(seenRoot.message, editedRoot.message);
  assert.deepEqual(seenRoot.props, { fixture_label: true });
  async function expectUnavailable(client: PostsApi, status: number) {
    const response = await client.getEditHistoryForPostRaw(query).then(
      () => assert.fail("Expected an unavailable edit history"),
      (error: unknown) => {
        assert.ok(error instanceof ResponseError);
        return error.response;
      },
    );
    assert.equal(response.status, status);
    const body = await response.text();
    assert.ok(JSON.parse(body).id);
    for (const text of texts) assert.ok(!body.includes(text));
  }
  await expectUnavailable(author, 404);
  const initial = reply.fileIds ?? [];
  assert.equal(initial.length, 2);
  assert.deepEqual(new Set(initial), new Set(files.slice(0, 2)));
  const unavailableFileId = "z".repeat(26);
  for (const [message, fileIds, expected] of [
    [texts[1], undefined, initial],
    [texts[2], [...files.slice(1, 3), unavailableFileId], files.slice(1, 3)],
    [texts[3], [], []],
  ] as const) {
    const edited = await editPublishedPostMessage(
      author,
      authorId,
      target,
      fileIds === undefined ? message : { message, fileIds },
    );
    const observed: Post | undefined = (await peer.getPostThread(query))
      .posts?.[reply.id];
    assert.ok(observed);
    const attached = edited.attachments?.fileIds ?? [];
    assert.equal(edited.message, message);
    assert.equal(observed.message, message);
    assert.equal(observed.rootId, root.id);
    assert.deepEqual(new Set(attached), new Set(expected));
    assert.deepEqual(observed.fileIds ?? [], attached);
    if (fileIds === undefined) assert.deepEqual(attached, initial);
    const metadata = await peer.getFileInfosForPost(query);
    assert.deepEqual(
      new Set((metadata ?? []).map(({ id }) => id)),
      new Set(expected),
    );
  }
  const current = await author.getPost(query);
  assert.equal(current.id, reply.id);
  assert.equal(current.message, texts[3]);
  const previous = await author.getEditHistoryForPost(query);
  assert.deepEqual(
    previous.map((row) => row.message),
    texts.slice(0, -1).reverse(),
  );
  const ids = new Set([reply.id]);
  for (const row of previous) {
    assert.ok(row.id && !ids.has(row.id));
    ids.add(row.id);
    assert.equal(row.originalId, reply.id);
    assert.equal(row.rootId, root.id);
    assert.equal(row.channelId, channelId);
    assert.equal(row.userId, authorId);
    assert.ok(row.deleteAt && row.deleteAt > 0);
  }
  assert.ok(previous[0].editAt && previous[0].editAt > 0);
  assert.equal(previous.at(-1)?.editAt, 0);
  const revisions = await readPostEditHistory(author, authorId, {
    id: reply.id,
    userId: authorId,
    channelId,
    rootId: root.id,
  });
  assert.deepEqual(
    revisions,
    previous.map((row) => ({
      id: row.id,
      message: row.message,
      timestamp: row.editAt || row.createAt,
      fileIds: row.fileIds ?? [],
    })),
  );
  assert.equal((await peer.getPost(query)).message, current.message);
  await expectUnavailable(peer, 403);
  await expectUnavailable(anonymous, 401);
  await assert.rejects(
    peer.patchPost({ ...query, patchPostRequest: { message: "Peer edit" } }),
    (error) => error instanceof ResponseError && error.response.status === 403,
  );
  assert.equal((await peer.getPost(query)).message, current.message);
  await deletePublishedPost(author, target);
  const thread = await peer.getPostThread({ postId: root.id });
  assert.ok(!thread.posts?.[reply.id]);
  assert.equal(thread.posts?.[root.id]?.message, rootMessage);
  await expectUnavailable(author, 403);
  const moderationFile = files[3];
  const subject = await author.createPost({
    createPostRequest: {
      channelId,
      rootId: root.id,
      message: "Moderation target",
      fileIds: [moderationFile],
    },
  });
  assert.ok(subject.id);
  const subjectTarget = { ...target, id: subject.id };
  const forbidden = (error: unknown) =>
    error instanceof ResponseError && error.response.status === 403;
  await assert.rejects(
    editPublishedPostMessage(peer, moderation.peerId, subjectTarget, "Denied"),
    forbidden,
  );
  await assert.rejects(deletePublishedPost(peer, subjectTarget), forbidden);
  const moderated = await editPublishedPostMessage(
    moderation.moderator,
    moderation.moderatorId,
    subjectTarget,
    "Moderated reply",
  );
  assert.equal(moderated.userId, authorId);
  assert.equal(moderated.rootId, root.id);
  assert.deepEqual(moderated.attachments?.fileIds, [moderationFile]);
  assert.equal(
    (await author.getPost({ postId: subject.id })).message,
    "Moderated reply",
  );
  await assert.rejects(
    moderation.moderator.getEditHistoryForPost({ postId: subject.id }),
    forbidden,
  );
  await deletePublishedPost(moderation.moderator, rootTarget);
  for (const postId of [root.id, subject.id]) {
    await assert.rejects(
      author.getPost({ postId }),
      (error) =>
        error instanceof ResponseError &&
        [403, 404].includes(error.response.status),
    );
  }
  console.log(
    `Mattermost ${version} verified the author's edit history and permissions, and the peer observed preserved, partially accepted, and cleared reply attachments.`,
  );
}
