/** Plain text and binary paste stay with the native editor. */
export function composerPasteText(
  data: Pick<DataTransfer, "getData" | "files">,
  message: string,
  start: number,
  end: number,
): string | undefined {
  if (data.files.length) return;
  const url = data.getData("text/plain").trim();
  if (start !== end && /^https?:\/\/[^\s]+$/iu.test(url) && isWebAddress(url)) {
    if (
      message.slice(0, start).endsWith("](") &&
      /^\s*(?:(?:"[^"\n]*"|'[^'\n]*'|\([^()\n]*\))\s*)?\)/u.test(
        message.slice(end),
      )
    )
      return;
    const label = message.slice(start, end).replace(/([\\[\]])/gu, "\\$1");
    return `[${label}](${url.replaceAll("(", "%28").replaceAll(")", "%29")})`;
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
  const rows: string[][] = Array.from(table.rows, () => []);
  // HTML spans reserve slots on subsequent rows. Markdown has one cell per slot.
  for (const [y, row] of Array.from(table.rows).entries()) {
    let x = 0;
    for (const cell of row.cells) {
      while (rows[y][x] !== undefined) x++;
      const height =
        cell.rowSpan ||
        (row.parentElement as HTMLTableSectionElement).rows.length -
          row.sectionRowIndex;
      for (let dy = 0; dy < height && y + dy < rows.length; dy++) {
        for (let dx = 0; dx < cell.colSpan; dx++) rows[y + dy][x + dx] = "";
      }
      rows[y][x] = (cell.textContent ?? "")
        .trim()
        .replace(/\s+/gu, " ")
        .replace(/([\\|])/gu, "\\$1");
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

function isWebAddress(value: string) {
  try {
    return Boolean(new URL(value).hostname);
  } catch {
    return false;
  }
}
