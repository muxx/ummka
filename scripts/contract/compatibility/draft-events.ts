import assert from "node:assert/strict";
import {
  Configuration,
  DraftsApi,
  PostsApi,
} from "../../../vendor/mattermost/index.js";
import { type FixtureFrame, subscribe } from "./event-stream.ts";

type Login = { id: string; token: string };

export async function checkDraftEventFanout(
  basePath: string,
  version: string,
  owner: Login,
  peer: Login,
  channelId: string,
  rootId: string,
) {
  const config = new Configuration({ basePath, accessToken: owner.token });
  const drafts = new DraftsApi(config);
  const posts = new PostsApi(config);
  const sockets = [owner, owner, peer].map(({ token }) =>
    subscribe(basePath, token, "", 0),
  );
  try {
    const ids = await Promise.all(
      sockets.map(async (socket) => {
        const hello = await socket.until((frame) => frame.event === "hello");
        const id = hello.data?.connection_id;
        assert.ok(id);
        return id;
      }),
    );
    assert.equal(new Set(ids).size, sockets.length);
    const [connectionId] = ids;
    const thread = { userId: "me", channelId, threadId: rootId, connectionId };

    async function upsert(message: string, root?: string) {
      const reply = await drafts.upsertDraftRaw({
        draftUpsertRequest: { channelId, rootId: root, message },
        connectionId,
      });
      assert.equal(reply.raw.status, 201);
      return reply.value();
    }
    async function throughPost(message: string) {
      const marker = await posts.createPost({
        createPostRequest: { channelId, message },
      });
      assert.ok(marker.id);
      return Promise.all(
        sockets.map(async (socket) => {
          const events: FixtureFrame[] = [];
          await socket.until((frame) => {
            if (
              frame.event === "draft_created" ||
              frame.event === "draft_deleted" ||
              frame.event === "draft_updated"
            )
              events.push(frame);
            return (
              frame.event === "posted" &&
              typeof frame.data?.post === "string" &&
              JSON.parse(frame.data.post).id === marker.id
            );
          });
          return events;
        }),
      );
    }

    assert.ok(await upsert("First signed channel draft event"));
    assert.ok(await upsert("Edited signed channel draft event"));
    assert.ok(await upsert("Signed reply draft event", rootId));
    assert.equal((await drafts.deleteDraftForThread(thread)).status, "OK");
    const [echo, receiver, neighbor] = await throughPost(
      "Draft event boundary",
    );
    assert.deepEqual(echo, []);
    assert.deepEqual(neighbor, []);
    assert.deepEqual(
      receiver.map((frame) => {
        assert.equal(frame.broadcast?.user_id, owner.id);
        assert.equal(frame.broadcast?.channel_id, channelId);
        assert.ok(frame.data?.draft);
        const draft = JSON.parse(frame.data.draft);
        assert.equal(draft.user_id, owner.id);
        assert.equal(draft.channel_id, channelId);
        return [frame.event, draft.root_id, draft.message];
      }),
      [
        ["draft_created", "", "First signed channel draft event"],
        ["draft_created", "", "Edited signed channel draft event"],
        ["draft_created", rootId, "Signed reply draft event"],
        ["draft_deleted", rootId, "Signed reply draft event"],
      ],
    );
    assert.equal(JSON.parse(receiver[3].data?.draft ?? "{}").delete_at, 0);

    assert.equal((await drafts.deleteDraftForThread(thread)).status, "OK");
    assert.equal(await upsert(""), null);
    assert.deepEqual(await throughPost("No draft event boundary"), [
      [],
      [],
      [],
    ]);
  } finally {
    await Promise.all(sockets.map((socket) => socket.close()));
  }
  console.log(
    `Mattermost ${version} verified four ordered own draft addresses, no publisher echo or peer delivery, and both silent successes through a live post marker.`,
  );
}
