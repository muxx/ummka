import { marked } from "marked";
import { usesMacOSOverlay } from "../build-platform.ts";
import { lexPostMarkdown } from "../mattermost/post-markdown-lexer.ts";
import { markdownDestination, markdownTable } from "./composer-markdown.ts";
import { publishedLinkTarget } from "./published-link-target.ts";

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
  const markdown = markdownTable(table);
  if (!markdown) return;
  // Keep the surrounding clipboard text as supplied by the source application.
  table.remove();
  if (template.content.textContent?.trim()) return;
  const before = message.slice(0, start);
  const after = message.slice(end);
  return (
    (before
      ? "\n".repeat(2 - (before.match(/\n{0,2}$/u)?.[0].length ?? 0))
      : "") +
    markdown +
    (after ? "\n".repeat(2 - (after.match(/^\n{0,2}/u)?.[0].length ?? 0)) : "")
  );
}

function markdownLabel(label: string) {
  return label.replace(/([\\[\]])/gu, "\\$1");
}
