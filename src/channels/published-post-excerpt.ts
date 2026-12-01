import type {
  PublishedBlock,
  PublishedInline,
} from "./published-post-document.ts";

type Emoji = Extract<PublishedInline, { kind: "emoji" }>;
type Style = "code" | "emphasis" | "strong" | "strike";
type Run = {
  text: string;
  start: number;
  styles: readonly Style[];
  emoji?: Emoji;
};
export type CompactPostText = { text: string; runs: readonly Run[] };
const plain: readonly Style[] = [];
type ExcerptOptions = {
  includeTableCells?: boolean;
  includeTaskMarkers?: boolean;
};

/** Flatten blocks while keeping authored inline styles and indivisible emoji. */
export function compactPostText(
  document: readonly PublishedBlock[],
  { includeTableCells = true, includeTaskMarkers = false }: ExcerptOptions = {},
): CompactPostText {
  const runs: Run[] = [];
  let length = 0;
  let space = false;

  function write(source: string, styles: readonly Style[], emoji?: Emoji) {
    const normalized = source.replace(/\s+/gu, " ");
    const text = normalized.trim();
    if (text) {
      if (length && (space || normalized.startsWith(" ")))
        runs.push({ text: " ", start: length++, styles: plain });
      runs.push({ text, start: length, styles, emoji });
      length += text.length;
      space = normalized.endsWith(" ");
    } else if (normalized) space = true;
  }

  function readInlines(nodes: readonly PublishedInline[], styles = plain) {
    for (const node of nodes) {
      switch (node.kind) {
        case "text":
        case "imageDescription":
          write(node.text, styles);
          break;
        case "emoji":
          write(node.text, styles, node);
          break;
        case "code":
          write(node.text, [...styles, "code"]);
          break;
        case "lineBreak":
          space = true;
          break;
        case "linkLabel":
          readInlines(node.children, styles);
          break;
        default:
          readInlines(node.children, [...styles, node.kind]);
      }
    }
  }

  function readBlocks(blocks: readonly PublishedBlock[]) {
    for (const block of blocks) {
      switch (block.kind) {
        case "paragraph":
        case "heading":
          readInlines(block.children);
          break;
        case "quote":
          readBlocks(block.blocks);
          break;
        case "codeBlock":
          write(block.text, ["code"]);
          break;
        case "literal":
          write(block.text, plain);
          break;
        case "table":
          if (includeTableCells) {
            for (const row of [block.header, ...block.rows]) {
              for (const cell of row) {
                readInlines(cell);
                space = true;
              }
            }
          }
          break;
        case "list":
          for (const item of block.items) {
            if (includeTaskMarkers && item.taskMarker)
              write(`${item.taskMarker} `, plain);
            readBlocks(item.blocks);
          }
          break;
      }
      space = true;
    }
  }

  readBlocks(document);
  return { text: runs.map(({ text }) => text).join(""), runs };
}

/** A single line of plain text for a published post that has already been parsed. */
export function publishedPostExcerpt(
  document: readonly PublishedBlock[],
  options?: ExcerptOptions,
): string {
  return compactPostText(document, options).text;
}

/** Find the first run whose end is beyond a text offset. */
export function compactTextRun({ runs }: CompactPostText, offset: number) {
  let from = 0;
  let to = runs.length;
  while (from < to) {
    const index = Math.floor((from + to) / 2);
    const { start, text } = runs[index];
    if (start + text.length <= offset) from = index + 1;
    else to = index;
  }
  return from;
}

export function emojiAtCompactBoundary(
  projection: CompactPostText,
  offset: number,
) {
  const run = projection.runs[compactTextRun(projection, offset)];
  return run?.emoji && run.start < offset ? run : undefined;
}
