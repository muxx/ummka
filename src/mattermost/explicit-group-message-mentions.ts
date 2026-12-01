import { Parser, Renderer, TextRenderer, type Tokens } from "marked";
import type { Post } from "../../vendor/mattermost/index.js";
import { integrationCardMentionTexts } from "./integration-cards.ts";
import {
  lexPostMarkdown,
  withoutPostEmojiShortcodes,
} from "./post-markdown-lexer.ts";

type MentionKey = Readonly<{ key: string; caseSensitive?: boolean }>;
const channelMentionKeys = new Set(["@all", "@here", "@channel"]);
// Match WebApp's delimiter rules for CJK, Korean, Cyrillic and Thai keys.
const delimiterlessKey =
  /[\u3000-\u303f\u3040-\u309f\u30a0-\u30ff\uff00-\uff9f\u4e00-\u9faf\u3400-\u4dbf\uac00-\ud7a3\u1100-\u11ff\u3130-\u318f\u0400-\u04ff\u0500-\u052f\u2de0-\u2dff\u0e00-\u0e7f]/u;

class MentionImageText extends TextRenderer {
  override text(token: Tokens.Text | Tokens.Escape | Tokens.Tag) {
    return token.type === "text" ? token.raw : token.text;
  }

  override codespan() {
    return " ";
  }
}

/** Projects the shared Markdown tokens into the text searched for notification keys. */
class MentionText extends Renderer {
  private readonly imageText = new MentionImageText();

  override code() {
    return "\n";
  }
  override codespan() {
    return " ";
  }
  override blockquote({ tokens }: Tokens.Blockquote) {
    return `${this.parser.parse(tokens)}\n`;
  }
  override heading({ tokens }: Tokens.Heading) {
    return `${this.parser.parseInline(tokens)}\n`;
  }
  override paragraph({ tokens }: Tokens.Paragraph) {
    return `${this.parser.parseInline(tokens)}\n`;
  }
  override hr() {
    return "\n";
  }
  override list({ items }: Tokens.List) {
    return `${items.map((item) => item.tokens.map((block) => this.parser.parse([block])).join("\n")).join("\n")}\n`;
  }
  override checkbox({ raw }: Tokens.Checkbox) {
    return raw;
  }
  override table({ header, rows }: Tokens.Table) {
    return [header, ...rows]
      .flatMap((cells) =>
        cells.map((cell) => `${this.parser.parseInline(cell.tokens)}\n`),
      )
      .join("");
  }
  override strong({ tokens }: Pick<Tokens.Strong, "tokens">) {
    return ` ${this.parser.parseInline(tokens)} `;
  }
  override em(token: Tokens.Em) {
    return this.strong(token);
  }
  override del(token: Tokens.Del) {
    return this.strong(token);
  }
  override br() {
    return "\n";
  }
  override link({ tokens, text, autolink }: Tokens.Link) {
    return autolink ? ` ${text} ` : ` ${this.parser.parseInline(tokens)} `;
  }
  override image({ tokens }: Tokens.Image) {
    this.imageText.parser = this.parser;
    return ` ${this.parser.parseInline(tokens, this.imageText)} `;
  }
  override text(token: Tokens.Text | Tokens.Escape) {
    if (token.type === "escape") return token.text;
    if (token.tokens) return this.parser.parseInline(token.tokens);
    return token.escaped ? token.raw : withoutPostEmojiShortcodes(token.raw);
  }
}

/** Keys belong to the receiving account, including its mentionable groups. */
export function hasExplicitGroupMessageMention(
  post: Pick<Post, "message" | "props">,
  keys: readonly MentionKey[],
  ignoreChannelMentions: boolean,
) {
  const patterns = keys.flatMap(({ key, caseSensitive }) => {
    if (!key || (ignoreChannelMentions && channelMentionKeys.has(key)))
      return [];
    const literal = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = delimiterlessKey.test(key)
      ? literal
      : `(?:^|\\W)${literal}(?:\\b|_+\\b)`;
    return new RegExp(pattern, caseSensitive ? "" : "i");
  });
  if (!patterns.length) return false;

  return [post.message, ...integrationCardMentionTexts(post)].some((source) => {
    if (!source) return false;
    // Keep HTML literal while letting Marked recognize Markdown within the block.
    const text = Parser.parse(
      lexPostMarkdown(source, { notificationText: true }),
      {
        renderer: new MentionText(),
      },
    );
    return patterns.some((pattern) => pattern.test(text));
  });
}
