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

const leadingPipe = /^ *\|/u;

class PostTokenizer extends Tokenizer {
  override table(source: string): Tokens.Table | undefined {
    const header = this.rules.other.tableHeader.exec(source);
    if (!header || !this.rules.other.tableDelimiter.test(header[2])) return;
    const leading = leadingPipe.test(header[2]);
    if (leading && !leadingPipe.test(header[1])) return;
    const align = cells(header[2]).map(alignment);
    const tokenizeRow = (line: string, header: boolean) =>
      cells(line).map((text, index) => ({
        text,
        tokens: this.lexer.inline(text),
        header,
        align: align[index] ?? null,
      }));
    // Both WebApps keep matching lines in the active table, even when a line
    // starts with another Markdown block marker.
    const rowPattern = leading ? leadingPipe : /\|/u;
    const rows: Tokens.TableCell[][] = [];
    let end = header[0].length;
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
      header: tokenizeRow(header[1], true),
      rows,
    };
  }
}

export function lexPostMarkdown(message: string) {
  const tokenizer = new PostTokenizer();
  const lexer = new Lexer({ gfm: true, tokenizer });
  // Mattermost does not start a table inside an already open paragraph.
  tokenizer.rules = {
    ...tokenizer.rules,
    block: {
      ...tokenizer.rules.block,
      paragraph: Lexer.rules.block.normal.paragraph,
    },
  };
  return lexer.lex(message);
}
