import {
  Lexer,
  type MarkedToken,
  type Token,
  Tokenizer,
  type Tokens,
} from "marked";
import { notificationBlockRules } from "../../vendor/mattermost-marked/block-rules.ts";

// The pinned lexer expands tabs before applying space-delimited definition
// grammar. Keep tabs intact for list indentation and consume the original span.
const notificationDefinitionRule = new RegExp(
  notificationBlockRules.def.source
    .replaceAll(" *", "[ \\t]*")
    .replaceAll(" +", "[ \\t]+"),
);

// These two pinned block rules embed the same definition rule as a lookahead.
function withDefinitionBoundary(rule: RegExp) {
  return new RegExp(
    rule.source.replaceAll(notificationBlockRules.def.source.slice(1), () =>
      notificationDefinitionRule.source.slice(1),
    ),
  );
}
const notificationParagraph = withDefinitionBoundary(
  notificationBlockRules.paragraph,
);
const notificationQuote = withDefinitionBoundary(
  notificationBlockRules.blockquote,
);

// WebApp 12 applies ASCII word boundaries to each Markdown text token.
const emojiShortcodePattern = /(?<!\w):([\w+-]+):(?!\w)/gu;

export function postEmojiShortcodes(source: string) {
  return source.matchAll(emojiShortcodePattern);
}

export function withoutPostEmojiShortcodes(source: string) {
  return source.replace(emojiShortcodePattern, "");
}

// Mattermost preserves authored cells beyond the header. Marked's default table
// tokenizer discards those cells before exposing tokens to the application.
function cells(row: string) {
  const result: string[] = [];
  let start = 0;
  let slashes = 0;
  const append = (end: number) => {
    result.push(row.slice(start, end).trim().replace(/\\\|/gu, "|"));
  };
  for (let i = 0; i < row.length; i++) {
    if (row[i] === "\\") {
      slashes++;
      continue;
    }
    if (row[i] === "|" && slashes % 2 === 0) {
      if (start > 0 || row.slice(0, i).trim()) append(i);
      start = i + 1;
    }
    slashes = 0;
  }
  if (start === 0 || row.slice(start).trim()) append(row.length);
  return result;
}

function alignment(delimiter: string): Tokens.TableCell["align"] {
  if (delimiter.startsWith(":"))
    return delimiter.endsWith(":") ? "center" : "left";
  return delimiter.endsWith(":") ? "right" : null;
}

function lastBlock(tokens: Token[]): Token | undefined {
  const token = tokens.at(-1);
  if (token?.type === "list")
    return lastBlock((token as Tokens.List).items.at(-1)?.tokens ?? []);
  if (token?.type === "blockquote")
    return lastBlock((token as Tokens.Blockquote).tokens);
  return token;
}

function isEmptyBlock(token: Token): boolean {
  return (
    token.type === "space" ||
    (token.type === "blockquote" &&
      (token as Tokens.Blockquote).tokens.every(isEmptyBlock))
  );
}

function containsPublishedBoundary(
  tokens: readonly Token[],
  test: (token: MarkedToken, nested: boolean) => boolean,
  nested = false,
): boolean {
  return (tokens as readonly MarkedToken[]).some((token) => {
    if (test(token, nested)) return true;
    switch (token.type) {
      case "blockquote":
        return containsPublishedBoundary(token.tokens, test, true);
      case "list":
        return token.items.some((item) =>
          containsPublishedBoundary(item.tokens, test, true),
        );
      default:
        return false;
    }
  });
}

class PostTokenizer extends Tokenizer {
  protected tableBodyLength(body: string) {
    return body.length;
  }

  override table(source: string): Tokens.Table | undefined {
    const header = this.rules.other.tableHeader.exec(source);
    if (!header || !this.rules.other.tableDelimiter.test(header[2])) return;
    const match = this.rules.block.table.exec(source);
    if (!match) return;
    const align = cells(header[2]).map(alignment);
    const tokenizeRow = (line: string, header: boolean) =>
      cells(line).map((text, index) => ({
        text,
        tokens: this.lexer.inline(text),
        header,
        align: align[index] ?? null,
      }));
    const rawBody = match[3] ?? "";
    const bodyLength = this.tableBodyLength(rawBody);
    // Marked's full match may include blank lines outside the body capture.
    let end = header[0].length + bodyLength;
    while (end > 0 && match[0][end - 1] === "\n") end--;
    const body = rawBody
      .slice(0, bodyLength)
      .replace(this.rules.other.tableRowBlankLine, "");
    return {
      type: "table",
      raw: match[0].slice(0, end),
      align,
      header: tokenizeRow(header[1], true),
      rows: body.trim()
        ? body.split("\n").map((line) => tokenizeRow(line, false))
        : [],
    };
  }
}

// The notification rule follows both pinned WebApps for these block edges.
// The shared typed lexer still owns inline tokens and real table cells.
class NotificationPostTokenizer extends PostTokenizer {
  private insideQuote = false;

  override html(): undefined {
    return undefined;
  }

  private continuesListText() {
    const { top, lastToken } = this.lexer.state;
    return !top && lastToken?.type === "text";
  }

  override def(source: string): Tokens.Def | undefined {
    if (this.insideQuote || this.continuesListText()) return super.def(source);
  }

  private withParagraph(raw: string): Tokens.Paragraph {
    return {
      type: "paragraph",
      raw,
      text: raw,
      tokens: this.lexer.inline(raw),
    };
  }

  override blockquote(source: string): Tokens.Blockquote | undefined {
    // Inside the quote, keep the same nested blocks and lazy lines as publishing.
    if (this.insideQuote) return super.blockquote(source);
    const legacy = notificationQuote.exec(source)?.[0];
    const span = legacy ?? this.rules.block.blockquote.exec(source)?.[0];
    if (!span) return;
    const [published, ...rest] = lexPostMarkdown(span);
    const afterQuote = rest.find((token) => !isEmptyBlock(token));
    // Keep a visible code block outside a quote as well as a code block
    // inside it. Other continuations retain the pinned quote grammar.
    const raw =
      published?.type === "blockquote" &&
      (!legacy ||
        afterQuote?.type === "code" ||
        lastBlock((published as Tokens.Blockquote).tokens)?.type === "code")
        ? published.raw
        : legacy;
    if (!raw) return;
    // Marked restores its quote flag before reparsing a lazy list continuation.
    this.insideQuote = true;
    try {
      return super.blockquote(raw);
    } finally {
      this.insideQuote = false;
    }
  }

  override paragraph(source: string): Tokens.Paragraph | undefined {
    if (this.insideQuote) return super.paragraph(source);
    const text = notificationParagraph.exec(source)?.[1];
    if (!text) return;
    const boundary = this.rules.block.paragraph.exec(source)?.[1];
    if (boundary && boundary.trimEnd().length !== text.trimEnd().length) {
      // A raw marker can belong to a literal HTML or an already active block.
      // Interrupt only at a block that the published document actually starts.
      const published = lexPostMarkdown(source);
      const [paragraph] = published;
      const next = published.find(
        (block, index) => index > 0 && !isEmptyBlock(block),
      );
      if (
        paragraph?.type === "paragraph" &&
        (next?.type === "code" ||
          (boundary.length < text.length &&
            (next?.type === "list" || next?.type === "table")))
      )
        return this.withParagraph(paragraph.raw.replace(/\n+$/u, ""));
    }
    return this.withParagraph(text.replace(/\n+$/u, ""));
  }

  override list(source: string): Tokens.List | undefined {
    if (this.insideQuote) return super.list(source);
    if (!this.rules.block.list.test(source)) return;
    let raw = notificationBlockRules.listSpan.exec(source)?.[0];
    if (!raw) return;
    if (raw.length < source.length && raw.endsWith("\n\n")) {
      // The legacy list boundary can fall on a blank line inside a fence.
      const last = lastBlock(lexPostMarkdown(raw.trimEnd()));
      if (last?.type === "code" && !(last as Tokens.Code).codeBlockStyle) {
        const [published] = lexPostMarkdown(source);
        if (published?.type === "list" && published.raw.length > raw.length)
          raw = published.raw;
      }
    }
    for (const { index, 0: newlines } of raw.matchAll(/\n+/gu)) {
      const end = index + newlines.length;
      const line = source.slice(end).split("\n", 1)[0];
      if (!notificationDefinitionRule.test(line)) continue;
      // Only a standalone definition ends the list. The published block
      // lexer resolves an ambiguous line in a nested table or code block.
      const last = lastBlock(
        lexPostMarkdown(source.slice(0, end + line.length)),
      );
      if (
        (last?.type === "code" ||
          (last?.type === "table" && line.includes("|"))) &&
        last.raw.trimEnd().endsWith(line.trim())
      )
        continue;
      return super.list(source.slice(0, end));
    }
    return super.list(raw);
  }

  override text(source: string): Tokens.Text | undefined {
    const raw = this.rules.block.text.exec(source)?.[0];
    if (raw)
      return { type: "text", raw, text: raw, tokens: this.lexer.inline(raw) };
  }

  override tableBodyLength(body: string) {
    if (this.insideQuote) return body.length;
    let offset = 0;
    for (const line of body.split("\n")) {
      // In an active table, even an escaped pipe belongs to an authored cell.
      // The cell splitter decides which pipes actually separate columns.
      if (!line.includes("|") && notificationDefinitionRule.test(line))
        return offset;
      offset += line.length + 1;
    }
    return body.length;
  }

  private notificationDefinition(source: string): Tokens.Def | undefined {
    // Let Marked merge a definition-shaped continuation into the list's text.
    if (this.insideQuote || this.continuesListText()) return;
    const rule = this.lexer.state.top
      ? notificationDefinitionRule
      : notificationBlockRules.def;
    const legacy = rule.exec(source);
    // The pinned one-line definition keeps unmatched URL punctuation and
    // leaves a quoted title on the following line in visible prose.
    if (legacy) {
      const [raw, label, href, title] = legacy;
      return {
        type: "def",
        tag: label.replace(/\s+/gu, " ").toLowerCase(),
        raw,
        href,
        title,
      };
    }
    // A definition that continues an existing paragraph is displayed as text.
    const previous = this.lexer.state.lastToken?.type;
    if (previous === "paragraph" || previous === "text") return;
    return super.def(source);
  }

  private notificationHtml(source: string) {
    const legacy = notificationBlockRules.html.exec(source)?.[0];
    const published = this.rules.block.html.exec(source)?.[0];
    if (legacy) {
      // A blank line can end the displayed HTML before the legacy closing tag.
      if (
        published &&
        published.length < legacy.length &&
        containsPublishedBoundary(
          lexPostMarkdown(legacy.slice(published.length)),
          (token) => token.type === "code",
        )
      )
        return published;
      return legacy;
    }
    const openingLine = published?.indexOf("\n") ?? -1;
    if (!published || openingLine < 0) return;
    if (this.rules.block.code.test(source.slice(published.length)))
      return published;
    // The pinned lexer treats standalone definitions after a tag as Markdown.
    // Inside a quoted or listed part of block HTML, the visible line is literal.
    const opening = this.rules.inline.tag.exec(published.trimStart())?.[0];
    const blockTag = !!opening && notificationBlockRules.html.test(opening);
    if (
      containsPublishedBoundary(
        lexPostMarkdown(published.slice(openingLine + 1)),
        (token, nested) =>
          (token.type === "code" && token.codeBlockStyle !== "indented") ||
          (token.type === "def" && nested && blockTag),
      )
    )
      return published;
  }

  notificationBlock(source: string) {
    const code = this.code(source);
    if (code && this.insideQuote) return;
    // Let the shared lexer merge an indented continuation of a list's text.
    // Keep code ahead of the pinned HTML and definition rules.
    if (code && this.lexer.state.lastToken?.type !== "text") return code;
    const raw = this.notificationHtml(source);
    if (raw) return code ?? this.withParagraph(raw);
    const definition = this.notificationDefinition(source);
    if (!definition) return;
    if (code) return code;
    const { tag, href, title } = definition;
    this.lexer.tokens.links[tag] ??= { href, title };
    return definition;
  }
}

export function lexPostMarkdown(
  message: string,
  { notificationText = false } = {},
) {
  if (!notificationText)
    return Lexer.lex(message, { gfm: true, tokenizer: new PostTokenizer() });
  const tokenizer = new NotificationPostTokenizer();
  return Lexer.lex(message, {
    gfm: true,
    tokenizer,
    extensions: {
      renderers: {},
      childTokens: {},
      block: [(source) => tokenizer.notificationBlock(source)],
    },
  });
}
