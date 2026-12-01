import type { EntryLanguage } from "../entry/language.ts";
import {
  type NameFormat,
  teammateName,
} from "../mattermost/channel-profiles.ts";
import type { IntegrationCard } from "../mattermost/integration-cards.ts";
import { publishedPostDocument } from "./published-post-document.ts";
import { publishedPostExcerpt } from "./published-post-excerpt.ts";

const copy = {
  en: {
    direct: "Direct Message",
    reply: (title: string) => `Reply in ${title}`,
    someone: "Someone",
    uploadedImage: "uploaded an image",
    uploadedFile: "uploaded a file",
    postedImage: "posted an image",
    posted: "posted a message",
  },
  ru: {
    direct: "Личное сообщение",
    reply: (title: string) => `Ответ в ${title}`,
    someone: "Кто-то",
    uploadedImage: "загрузил изображение",
    uploadedFile: "загрузил файл",
    postedImage: "опубликовал изображение",
    posted: "опубликовал сообщение",
  },
};

type ChannelKind = "O" | "P" | "D" | "G";
type NotificationCard = Pick<
  IntegrationCard,
  "fallback" | "pretext" | "text" | "image"
>;
type NotificationCopyInput = {
  locale: EntryLanguage;
  collapsedThreads: boolean;
  nameFormat: NameFormat;
  allowUsernameOverride: boolean;
  channel?: { kind: ChannelKind; displayName: string };
  author?: Parameters<typeof teammateName>[0];
  post: {
    message: string;
    rootId: string | null;
    overrideUsername?: string;
    cards?: readonly NotificationCard[];
  };
  event?: {
    channelKind?: ChannelKind;
    channelDisplayName?: string;
    senderName?: string;
    image?: boolean;
    otherFile?: boolean;
  };
};

/** Formats an already-confirmed post using the receiving account's data. */
export function desktopNotificationCopy({
  locale,
  collapsedThreads,
  nameFormat,
  allowUsernameOverride,
  channel,
  author,
  post,
  event,
}: NotificationCopyInput): { title: string; body: string } {
  const text = copy[locale];
  const kind = channel?.kind ?? event?.channelKind;
  const destination =
    kind === "D"
      ? text.direct
      : channel?.displayName || event?.channelDisplayName || "";
  const title =
    collapsedThreads && post.rootId ? text.reply(destination) : destination;
  const override = allowUsernameOverride ? post.overrideUsername?.trim() : "";
  const username = override || (author && teammateName(author, nameFormat));
  const eventSender = event?.senderName || text.someone;
  const sender =
    !username && eventSender.startsWith("@")
      ? eventSender
      : `@${username || eventSender}`;

  const cards = post.cards ?? [];
  let message = post.message;
  // An authored body takes precedence even if its Markdown leaves no text.
  if (!message) {
    for (const card of cards) {
      message = card.fallback || card.pretext || card.text || "";
      if (message) break;
    }
  }
  const preview = message
    ? publishedPostExcerpt(publishedPostDocument({ message }, "notification"), {
        includeTableCells: false,
        includeTaskMarkers: true,
      })
    : "";
  if (preview) return { title, body: `${sender}: ${preview}` };
  const action = event?.image
    ? text.uploadedImage
    : event?.otherFile
      ? text.uploadedFile
      : cards.some((card) => card.image?.url)
        ? text.postedImage
        : text.posted;
  return { title, body: `${sender} ${action}` };
}
