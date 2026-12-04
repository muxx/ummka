import { usesMacOSOverlay } from "../build-platform.ts";
import { marked } from "marked";
import TurndownService from "turndown";
import { lexPostMarkdown } from "../mattermost/post-markdown-lexer.ts";
import { publishedLinkTarget } from "./published-link-target.ts";

// Use the same inline Markdown converter as Mattermost Web inside the expanded table grid.
const cellFormat = new TurndownService({
  emDelimiter: "*",
  preformattedCode: true,
}).addRule("published-link", {
  filter: "a",
  replacement(content, element) {
    const href = element.getAttribute("href")?.trim();
    if (!href || !publishedLinkTarget(href.replaceAll("&", "&amp;")))
      return content;
    const title = element.getAttribute("title");
    const suffix = title ? ' "' + title.replace(/([\\"])/gu, "\\$1") + '"' : "";
    return `[${content}](${markdownDestination(href)}${suffix})`;
  },
});

// Turndown targets CommonMark. Published posts also interpret GFM strike delimiters.
const escapeText = cellFormat.escape.bind(cellFormat);
cellFormat.escape = (value) =>
  escapeText(
    value
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;"),
  ).replaceAll("~", "\\~");

// The table grammar consumes one backslash before a literal pipe. Inside code,
// an odd run of backslashes cannot be represented directly before that pipe.
function separateCodePipes(cell: HTMLTableCellElement) {
  for (const code of cell.querySelectorAll("code")) {
    const parts = (code.textContent ?? "").split(/(?<=\\)\|/u);
    if (parts.length === 1) continue;
    const nodes: Node[] = [];
    for (const [index, part] of parts.entries()) {
      if (index) nodes.push(document.createTextNode("|"));
      if (part) {
        const span = document.createElement("code");
        span.textContent = part;
        nodes.push(span);
      }
    }
    code.replaceWith(...nodes);
  }
}

/** Plain text and binary paste stay with the native editor. */
export function composerPasteText(
  data: Pick<DataTransfer, "getData" | "files">,
  message: string,
  start: number,
  end: number,
): string | undefined {
  const plain = data.getData("text/plain");
  const url = plain.trim();
  if (data.files.length && (!usesMacOSOverlay || !url)) return;
  if (data.files.length && !url) return;
  if (
    start !== end &&
    /^https?:\/\/[^\s]+$/iu.test(url) &&
    publishedLinkTarget(url.replaceAll("&", "&amp;"))?.kind === "web"
  ) {
    const destination = markdownDestination(url);
    if (/\]\(\s*<?$/u.test(message.slice(0, start))) {
      // Only a real Markdown link or image in this draft can own the selected URL slot.
      const marker = crypto.randomUUID();
      const probe = message.slice(0, start) + marker + message.slice(end);
      let destinationSlot = false;
      marked.walkTokens(lexPostMarkdown(probe), (token) => {
        if (
          (token.type === "link" || token.type === "image") &&
          token.href === marker
        )
          destinationSlot = true;
      });
      if (destinationSlot)
        return destination === plain ? undefined : destination;
    }
    return `[${markdownLabel(message.slice(start, end))}](${destination})`;
  }

  const html = data.getData("text/html");
  if (!/<table[\s>]/iu.test(html)) return;
  const template = document.createElement("template");
  template.innerHTML = html;
  template.content.querySelectorAll("style,script").forEach((el) => {
    el.remove();
  });
  for (const br of template.content.querySelectorAll("br")) br.replaceWith(" ");
  const tables = template.content.querySelectorAll("table");
  if (tables.length !== 1) return;
  const table = tables[0];
  if (/\b(?:js|blob|diff)-./u.test(table.className)) {
    if (!plain) return;
    const runs = plain.match(/`+/gu) ?? [];
    const fence = "`".repeat(
      runs.reduce((length, run) => Math.max(length, run.length + 1), 3),
    );
    return (
      (start ? "\n" : "") +
      fence +
      "\n" +
      plain +
      "\n" +
      fence +
      (end < message.length ? "\n" : "")
    );
  }
  const rows: string[][] = Array.from(table.rows, () => []);
  // HTML spans reserve slots on subsequent rows. Markdown has one cell per slot.
  for (const [y, row] of Array.from(table.rows).entries()) {
    let x = 0;
    for (const cell of row.cells) {
      while (rows[y][x] !== undefined) x++;
      const leftInGroup =
        (row.parentElement as HTMLTableSectionElement).rows.length -
        row.sectionRowIndex;
      const height = Math.min(cell.rowSpan || leftInGroup, leftInGroup);
      for (let dy = 0; dy < height && y + dy < rows.length; dy++) {
        for (let dx = 0; dx < cell.colSpan; dx++) rows[y + dy][x + dx] = "";
      }
      separateCodePipes(cell);
      rows[y][x] = cellFormat
        .turndown(cell)
        .replace(/\s*\n\s*/gu, " ")
        .replaceAll("|", "\\|");
      x += cell.colSpan;
    }
  }
  if (!rows.length) return;
  const columns = rows.reduce((max, row) => Math.max(max, row.length), 0);
  if (!columns) return;
  if (!table.rows[0].querySelector("th")) rows.unshift([]);
  rows.splice(1, 0, Array<string>(columns).fill("---"));
  const lines = rows.map((row) => {
    const cells = Array.from(
      { length: columns },
      (_, index) => row[index] ?? "",
    );
    return `| ${cells.join(" | ")} |`;
  });
  // Keep the surrounding clipboard text as supplied by the source application.
  table.remove();
  if (template.content.textContent?.trim()) return;
  const before = message.slice(0, start);
  const after = message.slice(end);
  return (
    (before
      ? "\n".repeat(2 - (before.match(/\n{0,2}$/u)?.[0].length ?? 0))
      : "") +
    lines.join("\n") +
    (after ? "\n".repeat(2 - (after.match(/^\n{0,2}/u)?.[0].length ?? 0)) : "")
  );
}

function markdownLabel(label: string) {
  return label.replace(/([\\[\]])/gu, "\\$1");
}

function markdownDestination(url: string) {
  // Backslashes quote Markdown delimiters without changing the address a server receives.
  return url
    .replaceAll("&", "&amp;")
    .replace(/[()\\<>]/gu, "\\$&")
    .replace(/\s/gu, encodeURIComponent);
}
