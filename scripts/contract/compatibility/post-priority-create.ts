import assert from "node:assert/strict";
import {
  ChannelsApi,
  Configuration,
  type CreatePostRequest,
  PostsApi,
  ResponseError,
  SystemApi,
  UsersApi,
} from "../../../vendor/mattermost/index.js";

export async function checkPublishedPostPriority(
  base: string,
  adminToken: string,
  authorToken: string,
  channelId: string,
  recipient: { id: string; username: string },
  expectedMembers: string[],
  version: string,
) {
  const configuration = new Configuration({
    basePath: base,
    accessToken: authorToken,
  });
  const author = await new UsersApi(configuration).getUser({ userId: "me" });
  assert.equal(author.roles, "system_user");
  assert.notEqual(author.id, recipient.id);
  const channels = new ChannelsApi(configuration);
  const members = await channels.getChannelMembers({
    channelId,
    page: 0,
    perPage: 20,
  });
  assert.deepEqual(
    members.map(({ userId }) => userId).sort(),
    [...expectedMembers].sort(),
  );
  assert.ok(members.some(({ userId }) => userId === recipient.id));
  const system = new SystemApi(configuration);
  const license = await (
    await system.getClientLicenseRaw({ format: "old" })
  ).raw.json();
  assert.equal(license.IsLicensed, "false");
  const settings = await fetch(`${base}/api/v4/config`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(settings.status, 200);
  const {
    PostPriority,
    AllowPersistentNotifications,
    AllowPersistentNotificationsForGuests,
    PersistentNotificationMaxRecipients,
  } = (await settings.json()).ServiceSettings;
  assert.equal(PostPriority, true);
  assert.equal(AllowPersistentNotifications, true);
  assert.equal(AllowPersistentNotificationsForGuests, false);
  assert.equal(PersistentNotificationMaxRecipients, 5);

  const posts = new PostsApi(configuration);
  async function publish(content: Omit<CreatePostRequest, "channelId">) {
    const response = await posts.createPostRaw({
      createPostRequest: { channelId, ...content },
    });
    assert.equal(response.raw.status, 201);
    const created = await response.raw.json();
    assert.equal(created.channel_id, channelId);
    assert.equal(created.user_id, author.id);
    assert.equal(created.type, "");
    assert.equal(created.message, content.message);
    const reading = await posts.getPostRaw({ postId: created.id });
    assert.equal(reading.raw.status, 200);
    const saved = await reading.raw.json();
    assert.equal(saved.id, created.id);
    assert.equal(saved.channel_id, channelId);
    assert.equal(saved.message, content.message);
    return {
      id: created.id,
      created: created.metadata?.priority,
      saved: saved.metadata?.priority,
    };
  }

  const ordinary = await publish({
    message: "Ordinary signed priority control",
  });
  assert.equal(ordinary.created, undefined);
  assert.equal(ordinary.saved, undefined);
  const urgent = { priority: "urgent", requestedAck: false };
  const omitted = await publish({
    message: "Urgent signed post with inherited notification field",
    metadata: { priority: urgent },
  });
  for (const priority of [omitted.created, omitted.saved]) {
    assert.equal(priority?.priority, "urgent");
    assert.equal(priority?.requested_ack, false);
    assert.equal(priority?.persistent_notifications ?? null, null);
  }
  const disabled = await publish({
    message: "Urgent signed post with persistent notifications off",
    metadata: { priority: { ...urgent, persistentNotifications: false } },
  });
  for (const priority of [disabled.created, disabled.saved]) {
    assert.equal(priority?.priority, "urgent");
    assert.equal(priority?.requested_ack, false);
    assert.equal(priority?.persistent_notifications, false);
  }

  const repeat = `Request persistent notifications for @${recipient.username}`;
  const reply = "Priority must not be accepted on a reply";
  async function refuse(
    createPostRequest: CreatePostRequest,
    status: number,
    id: string,
  ) {
    const result: unknown = await posts
      .createPostRaw({ createPostRequest })
      .catch((error: unknown) => error);
    assert.ok(result instanceof ResponseError);
    assert.equal(result.response.status, status);
    const body = await result.response.json();
    assert.equal(body.id, id);
    assert.equal(body.status_code, status);
    return { status, id };
  }
  const unlicensed = await refuse(
    {
      channelId,
      message: repeat,
      metadata: { priority: { ...urgent, persistentNotifications: true } },
    },
    501,
    "license_error.feature_unavailable",
  );
  const refusedReply = await refuse(
    {
      channelId,
      rootId: ordinary.id,
      message: reply,
      metadata: { priority: { priority: "important" } },
    },
    400,
    "api.post.post_priority.priority_post_only_allowed_for_root_post.request_error",
  );
  const latest = await posts.getPostsForChannel({
    channelId,
    page: 0,
    perPage: 20,
  });
  assert.ok(latest.posts);
  const history = Object.values(latest.posts);
  assert.deepEqual(
    new Set(history.filter(({ type }) => type === "").map(({ id }) => id)),
    new Set([ordinary.id, omitted.id, disabled.id]),
  );
  assert.ok(
    history.every(({ message }) => message !== repeat && message !== reply),
  );
  const pair = ({ created, saved }: Awaited<ReturnType<typeof publish>>) => ({
    create: created ?? "absent",
    get: saved ?? "absent",
  });
  console.log(
    `Mattermost ${version} published priority contract ${JSON.stringify({
      authorRole: author.roles,
      participants: members.length,
      explicitRecipients: 1,
      license: license.IsLicensed,
      PostPriority,
      AllowPersistentNotifications,
      AllowPersistentNotificationsForGuests,
      PersistentNotificationMaxRecipients,
      ordinary: pair(ordinary),
      omitted: pair(omitted),
      disabled: pair(disabled),
      unlicensed,
      refusedReply,
    })}`,
  );
}
