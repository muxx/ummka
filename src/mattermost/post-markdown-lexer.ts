import { Lexer, Tokenizer, type Tokens } from "marked";

// WebApp 12 applies ASCII word boundaries to each Markdown text token.
const emojiShortcodePattern = /(?<!\w):([\w+-]+):(?!\w)/gu;
// The pinned Mattermost Marked forks share this one-line definition grammar.
// Our block extension runs before indented code, so allow up to three spaces.
const notificationDefinition =
  /^ {0,3}\[([^\]]+)\]: *<?((?:\w*?:(?:\/\/)?|\/|#)[^\s>]+)>?(?: +["(]([^\n]+)[")])? *$/u;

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
  private readonly htmlBlocks: boolean;

  constructor(htmlBlocks: boolean) {
    super();
    this.htmlBlocks = htmlBlocks;
  }

  override html(source: string): Tokens.HTML | undefined {
    if (this.htmlBlocks) return super.html(source);
  }

  override def(source: string): Tokens.Def | undefined {
    if (this.htmlBlocks) return super.def(source);
  }

  notificationReference(source: string): Tokens.Def | undefined {
    if (this.lexer.state.inBlockquote) return;
    const end = source.indexOf("\n");
    const raw = end < 0 ? source : source.slice(0, end);
    const found = notificationDefinition.exec(raw);
    if (!found) return;
    const [, label, href, title] = found;
    const tag = label.replace(/\s+/gu, " ").toLowerCase();
    return { type: "def", tag, raw, href, title };
  }

  notificationReferenceStart(source: string) {
    if (this.lexer.state.inBlockquote) return;
    const paragraph = this.rules.block.paragraph.exec(source)?.[0] ?? "";
    for (let end = paragraph.indexOf("\n"); end >= 0; ) {
      const start = end + 1;
      if (this.notificationReference(paragraph.slice(start))) return start;
      end = paragraph.indexOf("\n", start);
    }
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
    let end = match[0].length;
    while (end > 0 && match[0][end - 1] === "\n") end--;
    const body = match[3]?.replace(this.rules.other.tableRowBlankLine, "");
    return {
      type: "table",
      raw: match[0].slice(0, end),
      align,
      header: tokenizeRow(header[1], true),
      rows: body?.trim()
        ? body.split("\n").map((line) => tokenizeRow(line, false))
        : [],
    };
  }
}

export function lexPostMarkdown(message: string, { htmlBlocks = true } = {}) {
  const tokenizer = new PostTokenizer(htmlBlocks);
  return Lexer.lex(message, {
    gfm: true,
    tokenizer,
    ...(htmlBlocks
      ? {}
      : {
          extensions: {
            renderers: {},
            childTokens: {},
            block: [
              function (source) {
                const definition = tokenizer.notificationReference(source);
                if (!definition) return;
                const { tag, href, title } = definition;
                this.lexer.tokens.links[tag] ??= { href, title };
                return definition;
              },
            ],
            startBlock: [
              (source) => tokenizer.notificationReferenceStart(source),
            ],
          },
        }),
  });
}
