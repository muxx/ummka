import { composerMarkdown, markdownTable } from "./composer-markdown.ts";

const format = composerMarkdown({
  headingStyle: "atx",
  codeBlockStyle: "fenced",
  bulletListMarker: "-",
  br: "",
})
  .addRule("strike", {
    filter: "del",
    replacement: (content) => "~~" + content + "~~",
  })
  .addRule("inline-emoji", {
    filter: "img",
    replacement: (_, img) => img.getAttribute("alt") ?? "",
  })
  .addRule("task", {
    filter: "input",
    replacement: (_, input) =>
      (input as HTMLInputElement).checked ? "[x] " : "[ ] ",
  })
  .addRule("table", {
    filter: "table",
    replacement: (_, table) =>
      "\n\n" +
      (markdownTable(table as HTMLTableElement, format, true) ?? "") +
      "\n\n",
  });

const controls = ".post-code-copy,.post-code-preview,.post-table-preview";
export function elementAt(node: Node | null) {
  return node instanceof Element ? node : node?.parentElement;
}

export function quoteSelection(range: Range, body: HTMLElement) {
  if (
    !body.contains(range.commonAncestorContainer) ||
    [range.startContainer, range.endContainer].some((node) =>
      elementAt(node)?.closest(controls),
    )
  )
    return "";
  const root = document.createElement("div");
  let fragment: Node = range.cloneContents();
  for (
    let node = elementAt(range.commonAncestorContainer);
    node && node !== body;
    node = node.parentElement
  ) {
    const shell = node.cloneNode(false);
    shell.appendChild(fragment);
    fragment = shell;
  }
  root.appendChild(fragment);
  for (const control of root.querySelectorAll(controls)) control.remove();
  for (const list of root.querySelectorAll("ol")) {
    const value = list.firstElementChild?.getAttribute("value");
    if (value) list.setAttribute("start", value);
  }
  if (
    !root.textContent?.trim() &&
    !root.querySelector('img[alt]:not([alt=""])')
  )
    return "";
  const markdown = format.turndown(root);
  return markdown
    ? markdown
        .split("\n")
        .map((line) => (line ? "> " + line : ">"))
        .join("\n") + "\n\n"
    : "";
}
