import { decodeHTMLStrict } from "entities/decode";
import { Lexer, type Links, Tokenizer, type Tokens } from "marked";
import { notificationBlockRules as mattermostBlockRules } from "../../vendor/mattermost-marked/block-rules.ts";
import { headingInlineRules } from "../../vendor/mattermost-marked/heading-inline-rules.ts";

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

class CardHeadingTokenizer extends PostTokenizer {
  private insideQuote = false;

  override paragraph(source: string): Tokens.Paragraph | undefined {
    const paragraph = super.paragraph(source);
    if (paragraph) paragraph.raw = paragraph.raw.replace(/\n+$/u, "");
    return paragraph;
  }

  override blockquote(source: string): Tokens.Blockquote | undefined {
    const quote = mattermostBlockRules.blockquote.exec(source);
    if (!quote) return;
    const previous = this.insideQuote;
    this.insideQuote = true;
    try {
      return super.blockquote(quote[0]);
    } finally {
      this.insideQuote = previous;
    }
  }

  override list(source: string): Tokens.List | undefined {
    const list = mattermostBlockRules.list.exec(source);
    return list ? super.list(list[0]) : undefined;
  }

  literalHtml(source: string): Tokens.Paragraph | undefined {
    if (this.rules.block.code.test(source)) return;
    const legacy = mattermostBlockRules.html.exec(source)?.[0];
    const modern = legacy ?? this.rules.block.html.exec(source)?.[0];
    if (!modern) return;
    let raw = modern;
    if (!legacy && this.lexer.state.top && !this.insideQuote) {
      // The WebApp treats unmatched block tags as literal prose and lets
      // the next reference definition end it.
      for (const { index } of modern.matchAll(/\n(?= *\[)/gu)) {
        if (mattermostBlockRules.def.test(source.slice(index + 1))) {
          raw = source.slice(0, index + 1);
          break;
        }
      }
    }
    return {
      type: "paragraph",
      raw,
      text: raw,
      tokens: this.lexer.inline(raw),
    };
  }

  override def(): undefined {
    // The pinned definition rule is handled before normal block merging.
    return undefined;
  }

  referenceDefinition(source: string): Tokens.Def | undefined {
    // Only outer prose defines references in LinkOnlyRenderer.
    if (
      this.insideQuote ||
      !this.lexer.state.top ||
      mattermostBlockRules.lheading.test(source) ||
      this.rules.block.code.test(source)
    )
      return;
    const match = mattermostBlockRules.def.exec(source);
    if (!match) return;
    const [raw, label, href, title] = match;
    const tag = label.toLowerCase();
    this.lexer.tokens.links[tag] = { href, title };
    return { type: "def", raw, tag, href, title };
  }

  override reflink(source: string, links: Links) {
    const match =
      this.rules.inline.reflink.exec(source) ??
      this.rules.inline.nolink.exec(source);
    if (!match) return;
    // The pinned lookup collapses whitespace in a reference, but keeps its edges.
    // Definitions retain their original spacing.
    const tag = (match[2] || match[1]).replace(/\s+/gu, " ").toLowerCase();
    const definition = links[tag];
    if (!definition)
      return { type: "text" as const, raw: source[0], text: source[0] };
    const prior = this.lexer.state.inLink;
    this.lexer.state.inLink = true;
    try {
      return {
        type: match[0].startsWith("!") ? ("image" as const) : ("link" as const),
        raw: match[0],
        text: match[1],
        href: definition.href,
        title: definition.title ?? null,
        tokens: this.lexer.inlineTokens(match[1]),
      };
    } finally {
      this.lexer.state.inLink = prior;
    }
  }

  override del(source: string): Tokens.Del | undefined {
    const match = headingInlineRules.del.exec(source);
    if (!match) return;
    const [raw, text] = match;
    return { type: "del", raw, text, tokens: this.lexer.inlineTokens(text) };
  }

  override url(source: string): Tokens.Link | undefined {
    const match = headingInlineRules.url.exec(source);
    if (!match) return;
    const raw = match[0].replace(headingInlineRules.trailing, "");
    const text = decodeHTMLStrict(raw);
    return {
      type: "link",
      raw,
      text,
      href: /^[a-z][a-z0-9+.-]*:/iu.test(raw) ? raw : `http://${raw}`,
      autolink: true,
      tokens: [{ type: "text", raw, text }],
    };
  }
}

export function lexPostHeading(message: string) {
  const tokenizer = new CardHeadingTokenizer();
  const lexer = new Lexer({
    gfm: true,
    tokenizer,
    extensions: {
      renderers: {},
      childTokens: {},
      // Marked 18 normally appends a definition to an open paragraph.
      // LinkOnlyRenderer registers the next-line definition as its own block.
      inline: [
        (source, tokens) => {
          // Marked can dispatch again just after an unmatched underscore.
          // Keep the text consumed by the WebApp across that boundary.
          const last = tokens.at(-1);
          if (
            last?.type !== "text" ||
            !last.raw.endsWith("_") ||
            !headingInlineRules.url.test(source)
          )
            return;
          const text = headingInlineRules.text.exec("_" + source)?.[0].slice(1);
          if (text) return { type: "text", raw: text, text };
        },
      ],
      block: [
        (source) =>
          tokenizer.referenceDefinition(source) ??
          tokenizer.literalHtml(source),
      ],
    },
  });
  // LinkOnlyRenderer keeps task markers as authored list text.
  tokenizer.rules.other = { ...tokenizer.rules.other, listIsTask: /(?!)/u };
  tokenizer.rules.block = {
    ...tokenizer.rules.block,
    paragraph: mattermostBlockRules.paragraph,
  };
  tokenizer.rules.inline = {
    ...tokenizer.rules.inline,
    text: headingInlineRules.text,
  };
  return lexer.lex(message);
}

export function lexPostMarkdown(message: string) {
  return Lexer.lex(message, { gfm: true, tokenizer: new PostTokenizer() });
}
