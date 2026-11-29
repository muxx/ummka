import assert from "node:assert/strict";
import { openPostCollection } from "../../../src/channels/post-collection.ts";
import { openPostNavigation } from "../../../src/channels/post-navigation.ts";
import { openResultTraversal } from "../../../src/channels/result-traversal.ts";
import { accountPostCollections } from "../../../src/mattermost/account-post-collections.ts";
import {
  readFileAnchor,
  readPostAnchor,
} from "../../../src/mattermost/message-anchors.ts";
import { accountCollectionActions } from "../../../src/mattermost/post-collection-actions.ts";
import { readPostDestination } from "../../../src/mattermost/post-destination.ts";
import {
  ChannelsApi,
  type Configuration,
  FilesApi,
  PostsApi,
  ResponseError,
  TeamsApi,
} from "../../../vendor/mattermost/index.js";

export async function checkResultTraversal(
  admin: Configuration,
  teamId: string,
  channelId: string,
  writer: { id: string; config: Configuration },
  reader: { id: string; config: Configuration },
) {
  const setup = new ChannelsApi(admin);
  await new TeamsApi(admin).addTeamMember({
    teamId,
    addTeamMemberRequest: { teamId, userId: writer.id },
  });
  for (const userId of [writer.id, reader.id]) {
    await setup.addChannelMember({
      channelId,
      addChannelMemberRequest: { userId },
    });
  }
  const passthrough = <T>(perform: () => Promise<T>) => perform();
  const author = new PostsApi(writer.config);
  const published = await author.createPost({
    createPostRequest: { channelId, message: "First navigation fixture" },
  });
  assert.ok(published.id);
  const reply = await author.createPost({
    createPostRequest: {
      channelId,
      rootId: published.id,
      message: "Second navigation fixture",
    },
  });
  assert.ok(reply.id);
  const account = {
    ...accountCollectionActions(reader.config, reader.id, passthrough),
    ...accountPostCollections(reader.config, reader.id, passthrough),
  };
  await account.setPostPinned(published.id, true);
  await account.setPostPinned(reply.id, true);
  const source = openPostCollection(account, { kind: "pins", channelId });
  await source.refresh();
  const owner = new AbortController();
  const view = openResultTraversal(
    { kind: "pins", model: source },
    { rid: 1, teamId, channelId, scroll: 18 },
    owner.signal,
  );
  const posts = new PostsApi(reader.config);
  const files = new FilesApi(reader.config);
  const opens: string[] = [];
  const open: Parameters<typeof view.open>[1] = async (target, signal) => {
    opens.push(target.id);
    const navigation = openPostNavigation(
      {
        readFileAnchor: (id, abort) => readFileAnchor(files, id, abort),
        readPostAnchor: (id, abort) => readPostAnchor(posts, id, abort),
        readPostDestination: (id, abort) =>
          readPostDestination(posts, id, abort),
        changeOwnMembership: async () =>
          assert.fail(
            "Browsing known private posts must not join their channel",
          ),
      },
      target,
      teamId,
      async () => false,
      signal,
    );
    try {
      const { target: result } = await navigation.open();
      if (result.kind !== "ready") return false;
      assert.equal(result.post.id, target.id);
      return true;
    } catch (error) {
      if (error instanceof ResponseError && error.response.status === 403)
        return false;
      throw error;
    }
  };
  try {
    assert.equal(await view.open(reply.id, open), true);
    const position = view.getSnapshot();
    assert.ok(position);
    assert.equal(position.count, 2);
    const step = position.canGoForward ? 1 : -1;
    assert.equal(await view.step(step, open), true);
    assert.equal(view.getSnapshot()?.rowId, published.id);
    await setup.removeUserFromChannel({ channelId, userId: reader.id });
    assert.equal(await view.step(step === 1 ? -1 : 1, open), false);
    assert.deepEqual(opens, [reply.id, published.id, reply.id]);
    assert.equal(view.getSnapshot()?.rowId, published.id);
    const returned = await view.takeOrigin(1, async (team, channel, signal) => {
      const membership = await new ChannelsApi(
        reader.config,
      ).getChannelMembersForUser({ userId: "me", teamId: team }, { signal });
      return membership.some((row) => row.channelId === channel);
    });
    assert.equal(returned, null);
    assert.equal(view.getSnapshot(), null);
  } finally {
    owner.abort();
    source.close();
  }
}
