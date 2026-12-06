import {
  type Configuration,
  PostsApi,
  StatusApi,
  UsersApi,
} from "../../vendor/mattermost/index.js";
import { desktopNotificationCopy } from "../channels/desktop-notification-copy.ts";
import type { EntryLanguage } from "../entry/language.ts";
import type { ChannelPostChange } from "./account-channel-events.ts";
import {
  directoryProblem,
  rethrowWithoutBody,
} from "./account-directory-error.ts";
import { profileNames } from "./channel-profiles.ts";
import { desktopNotificationDecision } from "./desktop-notification-policy.ts";
import { desktopNotificationSound } from "./desktop-notification-sound.ts";
import type { accountDesktopUnread } from "./desktop-unread.ts";
import { receivedIntegrationCards } from "./integration-cards.ts";
import { readOwnMentionGroups } from "./mention-group-reads.ts";
import { isChannelsTeamName, isMattermostId } from "./model-fields.ts";
import { receiverMentionKeys } from "./receiver-mention-keys.ts";

export type DesktopDeliveryReason = "post" | "reminder";

export async function prepareDesktopPost(
  config: Configuration,
  userId: string,
  change: Extract<ChannelPostChange, { kind: "created" }>,
  locale: EntryLanguage,
  context: Awaited<
    ReturnType<ReturnType<typeof accountDesktopUnread>["context"]>
  >,
  reason: DesktopDeliveryReason,
  signal: AbortSignal,
) {
  if (!context || !isChannelsTeamName(context.team))
    return "no_member" as const;
  const { channel, membership, collapsed } = context;
  const kind = channel.type;
  if (kind !== "D" && kind !== "G" && kind !== "O" && kind !== "P")
    return "unsupported_channel" as const;
  const reply = await new PostsApi(config).getPostRaw(
    { postId: change.postId },
    { signal },
  );
  const post = await reply.value();
  if (
    post.id !== change.postId ||
    post.channelId !== change.channelId ||
    (post.rootId || null) !== change.rootId ||
    post.deleteAt !== 0 ||
    !post.createAt ||
    !isMattermostId(post.userId)
  )
    return "post_unavailable" as const;
  const props: Record<string, unknown> = { ...post.props };
  if (post.userId === userId && props.from_webhook !== "true")
    return "own_post" as const;
  if (
    post.type?.startsWith("system_") &&
    !(post.type === "system_add_to_channel" && props.addedUserId === userId)
  )
    return "system_message" as const;
  const force = Boolean(props.force_notification);
  const lastView = membership.lastViewedAt ?? 0;
  // An earlier channel view must not clear a fresh reminder or a forced test banner.
  const clearOnReadAt =
    reason === "reminder" || force
      ? Math.max(post.createAt, lastView + 1)
      : post.createAt;
  if (!force && (!collapsed || !change.rootId) && clearOnReadAt <= lastView)
    return "already_read" as const;
  const oldServer = reply.raw.headers.get("x-version-id")?.startsWith("10.10.");
  if (!force && !oldServer && props.silent_notification === true)
    return "silent_notification" as const;
  const users = new UsersApi(config);
  const [self, status] = await Promise.all([
    users.getUser({ userId: "me" }, { signal }).catch(rethrowWithoutBody),
    context.statuses
      ? new StatusApi(config)
          .getUsersStatusesByIds({ requestBody: [userId] }, { signal })
          .catch(rethrowWithoutBody)
      : [],
  ]);
  if (self.id !== userId || !self.notifyProps || !membership.notifyProps)
    return "no_member" as const;
  const groups =
    kind === "G" && context.allowGroups
      ? await readOwnMentionGroups(config, userId, signal)
      : [];
  if (!force) {
    const decision = desktopNotificationDecision({
      account: self.notifyProps,
      membership: membership.notifyProps,
      status: status.find((row) => row.userId === userId)?.status,
      channelType: kind,
      collapsedThreads: collapsed,
      mentionKeys: receiverMentionKeys(self, groups).keys,
      change,
      post,
    });
    if (decision !== "eligible")
      return {
        "membership-unknown": "no_member",
        "channel-muted": "channel_muted",
        "user-status": "user_status",
        "level-none": "notify_level_none",
        "not-explicitly-mentioned": "not_explicitly_mentioned",
        "not-mentioned": "not_mentioned",
        "not-following": "not_following_thread",
      }[decision];
  }
  const authors = await users
    .getUsersByIds({ requestBody: [post.userId] }, { signal })
    .catch((error: unknown) => {
      const issue = directoryProblem(error);
      signal.throwIfAborted();
      if (typeof issue === "string") throw error;
      return [];
    });
  const author = authors.find((row) => row.id === post.userId);
  const { title, body } = desktopNotificationCopy({
    locale,
    nameFormat: context.nameFormat,
    collapsedThreads: collapsed,
    allowUsernameOverride: context.allowPostUsernameOverride,
    channel: { kind, displayName: channel.displayName ?? "" },
    author: author && profileNames(author),
    post: {
      message: post.message ?? "",
      rootId: change.rootId,
      overrideUsername:
        typeof props.override_username === "string"
          ? props.override_username
          : undefined,
      cards: receivedIntegrationCards(post, "complete"),
    },
    event: change.notification,
  });
  const sound = desktopNotificationSound(
    self.notifyProps,
    membership.notifyProps,
  );
  signal.throwIfAborted();
  return {
    title,
    body,
    siteName: context.siteName,
    createAt: post.createAt,
    clearOnReadAt,
    team: context.team,
    teamId: channel.teamId || "",
    deliveryTeamId: context.teamId,
    channelId: change.channelId,
    postId: change.postId,
    rootId: change.rootId,
    force,
    sound: sound.enabled ? sound.melody.toLowerCase() : undefined,
  };
}
