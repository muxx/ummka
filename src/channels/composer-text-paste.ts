import { marked } from "marked";
import { publishedLinkTarget } from "./published-link-target.ts";

/** Plain text and binary paste stay with the native editor. */
export function composerPasteText(
  data: Pick<DataTransfer, "getData" | "files">,
  message: string,
  start: number,
  end: number,
): string | undefined {
  if (data.files.length) return;
  const plain = data.getData("text/plain");
  const url = plain.trim();
  if (
    start !== end &&
    /^https?:\/\/[^\s]+$/iu.test(url) &&
    publishedLinkTarget(url)?.kind === "web"
  ) {
    const destination = markdownDestination(url);
    const opener = /\]\(\s*(<?)$/u.exec(message.slice(0, start));
    if (opener) {
      // Let the Markdown lexer recognize angle delimiters, escapes and optional titles.
      const probe = "[link](" + opener[1] + "destination" + message.slice(end);
      const first = marked.Lexer.lexInline(probe)[0];
      if (first?.type === "link" && first.href === "destination")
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
      rows[y][x] = cellMarkdown(cell).trim().replace(/\s+/gu, " ");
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

function cellMarkdown(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE)
    return (node.textContent ?? "").replace(/([\\|])/gu, "\\$1");
  const content = Array.from(node.childNodes, cellMarkdown).join("");
  if (node instanceof HTMLAnchorElement) {
    const href = node.getAttribute("href")?.trim();
    if (href && publishedLinkTarget(href))
      return `[${content.replace(/([[\]])/gu, "\\$1")}](${markdownDestination(href).replaceAll("|", "\\|")})`;
  }
  return content;
}

function markdownDestination(url: string) {
  // Backslashes quote Markdown delimiters without changing the address a server receives.
  return url.replace(/[()\\<>]/gu, "\\$&").replace(/\s/gu, encodeURIComponent);
}
