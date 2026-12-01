import {
  type Post,
  type PostMetadata,
  PostMetadataEmbedsInnerTypeEnum,
} from "../../vendor/mattermost/index.js";
import { isMattermostTime } from "./model-fields.ts";

type IntegrationCardField = Readonly<{
  title?: string;
  value?: string;
  short: boolean;
}>;

type IntegrationCardImage = Readonly<{
  url: string;
  metadata?: Readonly<{
    width: number;
    height: number;
    format?: string;
    frameCount?: number;
  }>;
}>;

export type IntegrationCard = Readonly<{
  fallback?: string;
  color?: string;
  pretext?: string;
  authorName?: string;
  authorLink?: string;
  authorIcon?: IntegrationCardImage;
  title?: string;
  titleLink?: string;
  text?: string;
  fields: readonly IntegrationCardField[];
  image?: IntegrationCardImage;
  thumbnail?: IntegrationCardImage;
  footer?: string;
  footerIcon?: IntegrationCardImage;
}>;

export type EmbedCoverage = "complete" | "partial";
export type CardRevision = Readonly<{ updateAt: number; dispatch: number }>;
export type CardSnapshot = CardRevision &
  Readonly<{ cards: readonly IntegrationCard[] }>;
const emptyCards: readonly IntegrationCard[] = Object.freeze([]);

function record(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === "object" && !Array.isArray(value))
    return value as Record<string, unknown>;
}

function sourceText(value: unknown) {
  if (typeof value === "string" && value !== "") return value;
}

function records(value: unknown): Record<string, unknown>[] | undefined {
  if (!Array.isArray(value)) return;
  return value.flatMap<Record<string, unknown>>((item) => record(item) ?? []);
}

function attachmentRecords(post: Pick<Post, "props">) {
  return records(record(post.props)?.attachments);
}

function cardFields(value: unknown): readonly IntegrationCardField[] {
  const fields: IntegrationCardField[] = [];
  for (const field of records(value) ?? []) {
    const title = sourceText(field.title);
    // Web clients stringify numeric values. Keep text in its authored form for Markdown.
    const text =
      typeof field.value === "number" && Number.isFinite(field.value)
        ? String(field.value)
        : sourceText(field.value);
    if (title !== undefined || text !== undefined)
      fields.push({ title, value: text, short: field.short === true });
  }
  return fields;
}

function cardImage(
  value: unknown,
  images: PostMetadata["images"],
): IntegrationCardImage | undefined {
  const url = sourceText(value);
  if (!url) return undefined;
  const image = images && Object.hasOwn(images, url) ? images[url] : undefined;
  if (!isMattermostTime(image?.width, 1) || !isMattermostTime(image?.height, 1))
    return { url };
  return {
    url,
    metadata: {
      width: image.width,
      height: image.height,
      format: sourceText(image.format),
      frameCount: isMattermostTime(image.frameCount, 0)
        ? image.frameCount
        : undefined,
    },
  };
}

export type CardExcerptSource = Pick<
  IntegrationCard,
  "title" | "titleLink" | "text"
>;

function excerptSource(card: Record<string, unknown>): CardExcerptSource {
  const titleLink = sourceText(card.title_link);
  return {
    title: sourceText(card.title),
    text: sourceText(card.text),
    ...(titleLink && { titleLink }),
  };
}

function cardText(card: Record<string, unknown>) {
  return {
    pretext: sourceText(card.pretext),
    ...excerptSource(card),
    footer: sourceText(card.footer),
  };
}

/** Use authored card text before display conversion of numeric values. */
export function integrationCardMentionTexts(post: Pick<Post, "props">) {
  return (attachmentRecords(post) ?? []).flatMap((card) => {
    const { pretext, title, text, footer } = cardText(card);
    return [
      pretext,
      title,
      text,
      footer,
      ...(records(card.fields) ?? []).flatMap((field) => [
        sourceText(field.title),
        sourceText(field.value),
      ]),
    ].filter((value) => value !== undefined);
  });
}

/** The thread list sends these display fields even when the root has no embed metadata. */
export function threadCardExcerpts(
  post: Post,
): CardExcerptSource[] | undefined {
  return attachmentRecords(post)?.map(excerptSource);
}

/** A read without complete embed metadata can leave the card list unobserved. */
export function receivedIntegrationCards(
  post: Post,
  coverage: "complete",
): readonly IntegrationCard[];
export function receivedIntegrationCards(
  post: Post,
  coverage: EmbedCoverage,
): readonly IntegrationCard[] | undefined;
export function receivedIntegrationCards(post: Post, coverage: EmbedCoverage) {
  if (
    post.metadata?.embeds?.[0]?.type !==
    PostMetadataEmbedsInnerTypeEnum.MessageAttachment
  )
    return coverage === "complete" ? emptyCards : undefined;

  const attachments = attachmentRecords(post);
  if (!attachments?.length) return emptyCards;

  const images = post.metadata.images;
  const cards: IntegrationCard[] = [];
  for (const card of attachments) {
    cards.push({
      fallback: sourceText(card.fallback),
      color: sourceText(card.color),
      authorName: sourceText(card.author_name),
      authorLink: sourceText(card.author_link),
      authorIcon: cardImage(card.author_icon, images),
      ...cardText(card),
      fields: cardFields(card.fields),
      image: cardImage(card.image_url, images),
      thumbnail: cardImage(card.thumb_url, images),
      footerIcon: cardImage(card.footer_icon, images),
    });
  }
  return cards;
}
