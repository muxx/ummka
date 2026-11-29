type Direction = HTMLTextAreaElement["selectionDirection"];
export type ComposerSelection = [
  start: number,
  end: number,
  direction: Direction,
];

const markup = {
  bold: "**",
  italic: "_",
  strike: "~~",
  code: "`",
  codeBlock: "\n```\n",
};

const linePrefixes = {
  quote: "> ",
  list: "- ",
  ordered: "1. ",
};

export type ComposerFormat =
  | keyof typeof markup
  | keyof typeof linePrefixes
  | "link";

export function formatComposerSelection(
  action: ComposerFormat,
  text: string,
  [start, end, direction]: ComposerSelection,
  linkLabel: string,
): { text: string; selection: ComposerSelection } {
  const selected = text.slice(start, end);
  if (action === "quote" || action === "list" || action === "ordered") {
    const first = start ? text.lastIndexOf("\n", start - 1) + 1 : 0;
    const last = selected.endsWith("\n") ? end - 1 : end;
    const marked = text
      .slice(first, last)
      .split("\n")
      .map((line, index) =>
        action === "ordered"
          ? `${index + 1}. ${line}`
          : linePrefixes[action] + line,
      )
      .join("\n");
    const caret = start + linePrefixes[action].length;
    return {
      text: text.slice(0, first) + marked + text.slice(last),
      selection:
        start === end
          ? [caret, caret, direction]
          : [first, first + marked.length, direction],
    };
  }
  if (action === "link") {
    const label = selected || linkLabel;
    const address = start + label.length + 3;
    return {
      text: text.slice(0, start) + `[${label}](https://)` + text.slice(end),
      selection: [address, address + "https://".length, "none"],
    };
  }
  const marker = markup[action];
  return {
    text: text.slice(0, start) + marker + selected + marker + text.slice(end),
    selection: [start + marker.length, end + marker.length, direction],
  };
}
