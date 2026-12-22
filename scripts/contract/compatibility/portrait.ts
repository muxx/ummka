import assert from "node:assert/strict";
import {
  ChannelsApi,
  type Configuration,
  PostsApi,
  ResponseError,
  UsersApi,
} from "../../../vendor/mattermost/index.js";

// The Android TLS fixture replays these wire fields through the generated Rust
// models. Check them against the signed responses on both supported servers.
export function portraitPost(id: string, channel: string, sender: string) {
  return {
    id,
    channel_id: channel,
    user_id: sender,
    type: "",
    delete_at: 0,
    props: {},
  };
}

export function portraitChannel(
  id: string,
  name: string,
  type: "D" | "G" | "O" | "P",
) {
  return { id, name, type, delete_at: 0 };
}

export async function checkPortrait(
  reader: Configuration,
  outsider: Configuration,
  recipient: string,
  sender: string,
  post: string,
  channel: string,
  shared: ReturnType<typeof portraitChannel>[],
  bot: string,
) {
  const posts = new PostsApi(reader);
  const channels = new ChannelsApi(reader);
  const message = await posts.getPostRaw({ postId: post });
  assert.partialDeepStrictEqual(
    await message.raw.json(),
    portraitPost(post, channel, sender),
  );
  const direct = await channels.getChannelRaw({ channelId: channel });
  assert.partialDeepStrictEqual(
    await direct.raw.json(),
    portraitChannel(channel, [sender, recipient].sort().join("__"), "D"),
  );
  const users = new UsersApi(reader);
  for (const userId of [sender, bot]) {
    const image = await users.getProfileImage({ userId });
    assert.ok(image.size > 0);
  }
  for (const expected of shared) {
    const other = await channels.getChannelRaw({ channelId: expected.id });
    assert.partialDeepStrictEqual(await other.raw.json(), expected);
  }
  await assert.rejects(
    new PostsApi(outsider).getPost({ postId: post }),
    (error: unknown) =>
      error instanceof ResponseError && error.response.status === 403,
  );
}
