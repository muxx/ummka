import { Lexer, type Token, Tokenizer, type Tokens } from "marked";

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

const webAppListBullet = /^( *)(?:[*+-]|\d+\.) +/u;

function listContentIndent(item: RegExpExecArray) {
  const marker = item[1].length;
  const body = item[2];
  if (!body?.trim()) return marker + 1;
  let spaces = 0;
  for (const character of body) {
    if (character === " ") spaces++;
    else if (character === "\t") spaces += 4 - ((marker + spaces) % 4);
    else break;
  }
  return marker + (spaces > 4 ? 1 : spaces);
}

class PostTokenizer extends Tokenizer {
  private inList = false;
  private readonly projection: PostMarkdownProjection;

  constructor(projection: PostMarkdownProjection) {
    super();
    this.projection = projection;
  }

  override list(source: string): Tokens.List | undefined {
    const firstItem = this.rules.block.list.exec(source);
    if (!firstItem) return;
    const previous = this.inList;
    if (!previous) source = this.beforeFollowingTable(source, firstItem);
    // A quote can start its own block pass inside a list item.
    this.inList = true;
    try {
      return super.list(source);
    } finally {
      this.inList = previous;
    }
  }

  private beforeFollowingTable(source: string, firstItem: RegExpExecArray) {
    const marker = firstItem[1].trim();
    const sameList = this.rules.other.listItemRegex(
      marker.length > 1 ? `\\d{1,9}\\${marker.at(-1)}` : `\\${marker}`,
    );
    const rules = this.rules.other;
    let indent = listContentIndent(firstItem);
    let oneLine = true;
    let newline = source.indexOf("\n");
    while (newline !== -1) {
      const offset = newline + 1;
      if (offset >= source.length) break;
      const rest = source.slice(offset);
      // Match the current Marked list's boundaries before looking for a lazy tail.
      if (
        rules.hrRegex(indent).test(rest) ||
        rules.fencesBeginRegex(indent).test(rest) ||
        rules.headingBeginRegex(indent).test(rest) ||
        rules.htmlBeginRegex(indent).test(rest) ||
        rules.blockquoteBeginRegex(indent).test(rest)
      )
        break;
      if (rules.nextBulletRegex(indent).test(rest)) {
        const item = sameList.exec(rest);
        if (!item) break;
        indent = listContentIndent(item);
        oneLine = true;
      } else if (rest[0] === " " || rest[0] === "\t") {
        oneLine = false;
      } else if (rest[0] !== "\n") {
        if (oneLine && tableHeader(rest, "line-or-end"))
          return source.slice(0, offset);
        break;
      }
      newline = source.indexOf("\n", offset);
    }
    return source;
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

  earlyNotificationTable(
    source: string,
    tokens: Token[],
  ): Tokens.Table | undefined {
    const header = this.readTableHeader(source);
    if (!header || header.leading) return;
    // WebApp keeps different bullet styles in one list at the same indentation.
    const bullet = webAppListBullet.exec(source);
    const last = tokens.at(-1);
    const gap = last?.type === "space" ? last : undefined;
    const previous = gap ? tokens.at(-2) : last;
    const previousBullet =
      previous?.type === "list" ? webAppListBullet.exec(previous.raw) : null;
    if (
      bullet &&
      previousBullet &&
      bullet[1].length >= previousBullet[1].length &&
      !gap?.raw.includes("\n\n\n")
    )
      return;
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
        block: [
          (source, tokens) => tokenizer.earlyNotificationTable(source, tokens),
        ],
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
