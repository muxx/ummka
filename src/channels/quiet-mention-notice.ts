import { type EntryLanguage, formatList } from "../entry/language.ts";
import {
  type ChannelMention,
  channelMentionSuppression,
} from "./mention-confirmation.ts";
import type { VisiblePostContext } from "./prepare-visible-post.ts";

export function quietMentionNotice(
  language: EntryLanguage,
  mentions: readonly ChannelMention[],
  context:
    | Pick<VisiblePostContext, "channelPermission" | "settings">
    | undefined,
  members: number | undefined,
) {
  if (!mentions.length || !context || context.channelPermission === "unknown")
    return "";
  const maximum = context.settings?.maxNotificationsPerChannel;
  const reason = channelMentionSuppression(
    context.channelPermission === "allowed",
    members,
    maximum === undefined ? undefined : BigInt(maximum),
  );
  if (!reason) return "";
  const list = formatList(language, mentions);
  if (language === "ru") {
    const verb =
      mentions.length > 1 ? "никого не уведомят" : "никого не уведомит";
    const detail =
      reason === "permission"
        ? "нет права упоминать весь канал"
        : `число участников (${members}) достигло порога рассылки (${maximum})`;
    return `${list} ${verb}: ${detail}.`;
  }
  const detail =
    reason === "permission"
      ? "you don’t have permission to notify the whole channel"
      : `the channel member count (${members}) has reached the notification threshold (${maximum})`;
  return `${list} won’t notify anyone: ${detail}.`;
}
