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
  heading: "### ",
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
  if (
    action === "heading" ||
    action === "quote" ||
    action === "list" ||
    action === "ordered"
  ) {
    const first = start ? text.lastIndexOf("\n", start - 1) + 1 : 0;
    const touched = selected.endsWith("\n") ? end - 1 : end;
    const newline = text.indexOf("\n", touched);
    const last =
      action === "heading" ? (newline < 0 ? text.length : newline) : touched;
    const lines = text.slice(first, last).split("\n");
    const removeHeading =
      action === "heading" &&
      lines.every((line) => line.startsWith(linePrefixes.heading));
    const marked = lines
      .map((line, index) =>
        removeHeading
          ? line.slice(linePrefixes.heading.length)
          : action === "ordered"
            ? `${index + 1}. ${line}`
            : linePrefixes[action] + line,
      )
      .join("\n");
    if (action === "heading") {
      const prefix = linePrefixes.heading.length;
      const map = (offset: number) => {
        let delta = 0;
        let line = first;
        for (const value of lines) {
          if (offset < line) break;
          delta += removeHeading ? -Math.min(prefix, offset - line) : prefix;
          line += value.length + 1;
        }
        return offset + delta;
      };
      return {
        text: text.slice(0, first) + marked + text.slice(last),
        selection: [map(start), map(end), direction],
      };
    }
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
