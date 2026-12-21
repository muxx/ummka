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
    create_at: 100,
    root_id: "",
    user_id: sender,
    type: "",
    delete_at: 0,
    props: {},
  };
}

export function portraitChannel(id: string, name: string, type: "D" | "G") {
  return { id, name, type, delete_at: 0 };
}

export async function checkPortrait(
  reader: Configuration,
  outsider: Configuration,
  recipient: string,
  sender: string,
  post: string,
  channel: string,
  group: { id: string; name: string },
) {
  const posts = new PostsApi(reader);
  const channels = new ChannelsApi(reader);
  const message = await posts.getPostRaw({ postId: post });
  const wire = await message.raw.json();
  assert.ok(Number.isSafeInteger(wire.create_at) && wire.create_at > 0);
  assert.partialDeepStrictEqual(wire, {
    ...portraitPost(post, channel, sender),
    create_at: wire.create_at,
  });
  const direct = await channels.getChannelRaw({ channelId: channel });
  assert.partialDeepStrictEqual(
    await direct.raw.json(),
    portraitChannel(channel, [sender, recipient].sort().join("__"), "D"),
  );
  const image = await new UsersApi(reader).getProfileImage({ userId: sender });
  assert.ok(image.size > 0);
  const other = await channels.getChannelRaw({ channelId: group.id });
  assert.partialDeepStrictEqual(
    await other.raw.json(),
    portraitChannel(group.id, group.name, "G"),
  );
  await assert.rejects(
    new PostsApi(outsider).getPost({ postId: post }),
    (error: unknown) =>
      error instanceof ResponseError && error.response.status === 403,
  );
}
