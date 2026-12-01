import type {
  ChannelNotifyProps,
  Post,
  UserNotifyProps,
} from "../../vendor/mattermost/index.js";
import type { ChannelPostChange } from "./account-channel-events.ts";
import { hasExplicitGroupMessageMention } from "./explicit-group-message-mentions.ts";
import type { receiverMentionKeys } from "./receiver-mention-keys.ts";

type CreatedPost = Extract<ChannelPostChange, { kind: "created" }>;

type DesktopNotificationInput = {
  account: Pick<UserNotifyProps, "desktop" | "channel">;
  membership: Pick<
    ChannelNotifyProps,
    "desktop" | "markUnread" | "ignoreChannelMentions"
  > | null;
  status?: string;
  channelType: "O" | "P" | "D" | "G";
  collapsedThreads: boolean;
  mentionKeys: Readonly<ReturnType<typeof receiverMentionKeys>["keys"]>;
  change: Pick<CreatedPost, "rootId" | "audience">;
  post: Pick<Post, "message" | "props">;
};

/** Evaluates one recipient's desktop settings for an ordinary incoming post. */
export function desktopNotificationDecision({
  account,
  membership,
  status,
  channelType,
  collapsedThreads,
  mentionKeys,
  change: { rootId, audience },
  post,
}: DesktopNotificationInput) {
  if (!membership) return "membership-unknown";
  if (membership.markUnread === "mention") return "channel-muted";
  if (status === "dnd" || status === "ooo") return "user-status";

  const channelLevel = membership.desktop || "default";
  const defaultLevel =
    channelType === "G" && account.desktop === "mention"
      ? "all"
      : account.desktop || "all";
  const level = channelLevel === "default" ? defaultLevel : channelLevel;

  if (level === "none") return "level-none";
  if (level === "mention") {
    if (channelType === "D") return "eligible";
    if (channelType === "G") {
      const channelOverride = membership.ignoreChannelMentions || "default";
      const ignoreChannelMentions =
        channelOverride === "default"
          ? account.channel === "false"
          : channelOverride === "on";
      return hasExplicitGroupMessageMention(
        post,
        mentionKeys,
        ignoreChannelMentions,
      )
        ? "eligible"
        : "not-explicitly-mentioned";
    }
    if (audience.mentioned !== true && audience.following !== true)
      return "not-mentioned";
  }
  if (
    level === "all" &&
    collapsedThreads &&
    rootId !== null &&
    audience.following !== true
  )
    return "not-following";
  return "eligible";
}
