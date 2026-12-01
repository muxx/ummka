import { Lexer, Tokenizer, type Tokens } from "marked";
import { notificationBlockRules } from "../../vendor/mattermost-marked/block-rules.ts";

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
  override html(): undefined {
    return undefined;
  }

  override def(): undefined {
    return undefined;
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
    const raw = notificationBlockRules.blockquote.exec(source)?.[0];
    if (!raw) return;
    // Lex the complete quote body as one block, as both pinned WebApps do.
    const text = raw.replace(/^ *> ?/gmu, "");
    const { top, inBlockquote } = this.lexer.state;
    this.lexer.state.inBlockquote = true;
    const tokens = this.lexer.blockTokens(text);
    this.lexer.state.top = top;
    this.lexer.state.inBlockquote = inBlockquote;
    return { type: "blockquote", raw, text, tokens };
  }

  override paragraph(source: string): Tokens.Paragraph | undefined {
    const found = notificationBlockRules.paragraph.exec(source);
    if (found) return this.withParagraph(found[1].replace(/\n+$/u, ""));
  }

  override list(source: string): Tokens.List | undefined {
    const found = notificationBlockRules.list.exec(source);
    if (found) return super.list(found[0]);
  }

  override text(source: string): Tokens.Text | undefined {
    const raw = this.rules.block.text.exec(source)?.[0];
    if (raw)
      return { type: "text", raw, text: raw, tokens: this.lexer.inline(raw) };
  }

  override tableBodyLength(body: string) {
    if (this.lexer.state.inBlockquote) return body.length;
    let offset = 0;
    for (const line of body.split("\n")) {
      if (notificationBlockRules.def.test(line)) return offset;
      offset += line.length + 1;
    }
    return body.length;
  }

  notificationBlock(source: string) {
    const code = this.code(source);
    if (code) return code;
    const raw = notificationBlockRules.html.exec(source)?.[0];
    if (raw) return this.withParagraph(raw);
    if (this.lexer.state.inBlockquote) return;
    const definition = notificationBlockRules.def.exec(source);
    if (!definition) return;
    const [reference, label, href, title] = definition;
    const tag = label.replace(/\s+/gu, " ").toLowerCase();
    this.lexer.tokens.links[tag] ??= { href, title };
    return {
      type: "def",
      tag,
      raw: reference,
      href,
      title,
    } satisfies Tokens.Def;
  }
}

export function lexPostMarkdown(
  message: string,
  { notificationText = false } = {},
) {
  if (!notificationText)
    return Lexer.lex(message, { gfm: true, tokenizer: new PostTokenizer() });
  const tokenizer = new NotificationPostTokenizer();
  return Lexer.lex(message.replace(/\t/gu, "    "), {
    gfm: true,
    tokenizer,
    extensions: {
      renderers: {},
      childTokens: {},
      block: [(source) => tokenizer.notificationBlock(source)],
    },
  });
}
