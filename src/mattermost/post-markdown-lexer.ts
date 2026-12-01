import { Lexer, Tokenizer, type Tokens } from "marked";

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

type TableBoundary = "line" | "line-or-end";
type PostMarkdownProjection = "channels" | "notification";

// The supported Mattermost clients share two table opening forms. Check each
// line separately so a long pipe-heavy heading cannot backtrack across lines.
function tableHeader(source: string, boundary: TableBoundary) {
  const headingEnd = source.indexOf("\n");
  if (headingEnd < 0) return;
  const heading = source.slice(0, headingEnd).replace(/^ */u, "");
  if (!heading.includes("|")) return;
  const delimiterEnd = source.indexOf("\n", headingEnd + 1);
  if (delimiterEnd < 0 && boundary === "line") return;
  const delimiter = source
    .slice(headingEnd + 1, delimiterEnd < 0 ? undefined : delimiterEnd)
    .replace(/^ */u, "");
  const leading = delimiter.startsWith("|");
  const valid = leading
    ? heading.startsWith("|") &&
      heading.length > 1 &&
      /^\| *[-:][-| :]*$/u.test(delimiter)
    : /^\S/u.test(heading) &&
      heading.includes("|", 1) &&
      /^[-:]+ *\|[-| :]*$/u.test(delimiter);
  if (valid)
    return {
      heading,
      delimiter,
      leading,
      end: delimiterEnd < 0 ? source.length : delimiterEnd + 1,
    };
}

class PostTokenizer extends Tokenizer {
  private inList = false;
  private readonly projection: PostMarkdownProjection;

  constructor(projection: PostMarkdownProjection) {
    super();
    this.projection = projection;
  }

  override list(source: string): Tokens.List | undefined {
    if (!this.rules.block.list.test(source)) return;
    const previous = this.inList;
    if (!previous) {
      // A lazy list continuation does not absorb a top-level Mattermost table.
      let newline = source.indexOf("\n");
      let firstContinuation = true;
      while (newline !== -1) {
        const offset = newline + 1;
        const start = source[offset];
        if (!start) break;
        if (start === " " || start === "\t") firstContinuation = false;
        else if (start !== "\n") {
          const rest = source.slice(offset);
          if (!this.rules.block.list.test(rest)) {
            if (firstContinuation && tableHeader(rest, "line-or-end"))
              source = source.slice(0, offset);
            break;
          }
          firstContinuation = true;
        }
        newline = source.indexOf("\n", offset);
      }
    }
    // A quote can start its own block pass inside a list item.
    this.inList = true;
    try {
      return super.list(source);
    } finally {
      this.inList = previous;
    }
  }

  private readTableHeader(source: string) {
    const { lastToken } = this.lexer.state;
    if (
      lastToken?.type === "paragraph" ||
      (this.projection === "notification" && this.inList)
    )
      return;
    // The WebApp list lexer appends a newline when handing its lazy tail back.
    const boundary =
      this.projection === "channels" || lastToken?.type === "list"
        ? "line-or-end"
        : "line";
    return tableHeader(source, boundary);
  }

  earlyNotificationTable(source: string): Tokens.Table | undefined {
    const header = this.readTableHeader(source);
    if (!header || header.leading) return;
    // WebApp checks this form after code and ATX headings, before lists and quotes.
    const { code, fences, heading } = this.rules.block;
    if (code.test(source) || fences.test(source) || heading.test(source))
      return;
    return this.readTable(source, header);
  }

  override table(source: string): Tokens.Table | undefined {
    const header = this.readTableHeader(source);
    if (!header || (this.projection === "notification" && !header.leading))
      return;
    return this.readTable(source, header);
  }

  private readTable(
    source: string,
    header: NonNullable<ReturnType<typeof tableHeader>>,
  ): Tokens.Table {
    const align = cells(header.delimiter).map(alignment);
    const tokenizeRow = (line: string, header: boolean) =>
      cells(line).map((text, index) => ({
        text,
        tokens: this.lexer.inline(text),
        header,
        align: align[index] ?? null,
      }));
    // Both WebApps keep matching lines in the active table, even when a line
    // starts with another Markdown block marker.
    const rowPattern = header.leading ? /^ *\|/u : /\|/u;
    const rows: Tokens.TableCell[][] = [];
    let end = header.end;
    while (end < source.length) {
      const newline = source.indexOf("\n", end);
      const lineEnd = newline === -1 ? source.length : newline;
      const line = source.slice(end, lineEnd);
      if (!rowPattern.test(line)) break;
      rows.push(tokenizeRow(line, false));
      end = newline === -1 ? lineEnd : lineEnd + 1;
    }
    if (source[end - 1] === "\n") end--;
    return {
      type: "table",
      raw: source.slice(0, end),
      align,
      header: tokenizeRow(header.heading, true),
      rows,
    };
  }
}

export function lexPostMarkdown(
  message: string,
  projection: PostMarkdownProjection = "channels",
) {
  const tokenizer = new PostTokenizer(projection);
  const lexer = new Lexer({
    gfm: true,
    tokenizer,
    ...(projection === "notification" && {
      extensions: {
        block: [(source) => tokenizer.earlyNotificationTable(source)],
        renderers: {},
        childTokens: {},
      },
    }),
  });
  // Mattermost does not start a table inside an already open paragraph.
  tokenizer.rules = {
    ...tokenizer.rules,
    block: {
      ...tokenizer.rules.block,
      paragraph: Lexer.rules.block.normal.paragraph,
    },
  };
  // The pinned WebApp lexers normalize these three characters before parsing.
  const source =
    projection === "notification"
      ? message
          .replaceAll("\t", "    ")
          .replaceAll("\u00a0", " ")
          .replaceAll("\u2424", "\n")
      : message;
  return lexer.lex(source);
}
