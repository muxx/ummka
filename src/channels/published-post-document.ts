import { decodeHTMLStrict } from "entities/decode";
import type { MarkedToken, Token, Tokens } from "marked";
import {
  lexPostHeading,
  lexPostMarkdown,
} from "../mattermost/post-markdown-lexer.ts";

import { publishedLinkTarget } from "./published-link-target.ts";

type Destination = ReturnType<typeof publishedLinkTarget>;
export type PublishedInline =
  | { kind: "text" | "code"; text: string }
  | { kind: "emoji"; name: string; text: string }
  | { kind: "imageDescription"; text: string; target: Destination }
  | { kind: "linkLabel"; children: PublishedInline[]; target: Destination }
  | { kind: "lineBreak" }
  | {
      kind: "emphasis" | "strong" | "strike";
      children: PublishedInline[];
    };

export type PublishedBlock =
  | { kind: "paragraph"; children: PublishedInline[] }
  | { kind: "heading"; level: number; children: PublishedInline[] }
  | { kind: "quote"; blocks: PublishedBlock[] }
  | { kind: "codeBlock"; language: string | null; text: string }
  | { kind: "rule" }
  | { kind: "literal"; text: string }
  | {
      kind: "table";
      align: ("left" | "center" | "right" | null)[];
      header: PublishedInline[][];
      rows: PublishedInline[][][];
    }
  | {
      kind: "list";
      start: number | null;
      loose: boolean;
      items: { taskMarker: string | null; blocks: PublishedBlock[] }[];
    };

// WebApp 12 applies ASCII word boundaries to each Markdown text token.
const publishedEmojiPattern = /(?<!\w):([\w+-]+):(?!\w)/gu;

const emphasisKinds = {
  strong: "strong",
  em: "emphasis",
  del: "strike",
} as const;

function appendText(nodes: PublishedInline[], text: string) {
  if (!text) return;
  const previous = nodes.at(-1);
  if (previous?.kind === "text") previous.text += text;
  else nodes.push({ kind: "text", text });
}

export function publishedInlineText(nodes: readonly PublishedInline[]): string {
  return nodes
    .map((node) => {
      if ("children" in node) return publishedInlineText(node.children);
      return node.kind === "lineBreak" ? "\n" : node.text;
    })
    .join("");
}

function appendAuthoredText(nodes: PublishedInline[], source: string) {
  const append = (text: string) => {
    for (const [index, line] of decodeHTMLStrict(text).split("\n").entries()) {
      if (index > 0) nodes.push({ kind: "lineBreak" });
      appendText(nodes, line);
    }
  };
  let start = 0;
  for (const { 0: text, 1: name, index } of source.matchAll(
    publishedEmojiPattern,
  )) {
    append(source.slice(start, index));
    nodes.push({ kind: "emoji", name, text });
    start = index + text.length;
  }
  append(source.slice(start));
}

// Marked also types optional extension nodes. Our shared lexer uses only its built-in grammar.
function inline(tokens: Token[], insideLink = false): PublishedInline[] {
  const nodes: PublishedInline[] = [];
  for (const token of tokens as MarkedToken[]) {
    switch (token.type) {
      case "text":
        if (token.escaped) appendText(nodes, token.raw);
        else appendAuthoredText(nodes, token.raw);
        break;
      case "escape":
        appendText(nodes, token.text);
        break;
      case "br":
        nodes.push({ kind: "lineBreak" });
        break;
      case "codespan":
        nodes.push({ kind: "code", text: token.text });
        break;
      case "strong":
      case "em":
      case "del": {
        nodes.push({
          kind: emphasisKinds[token.type],
          children: inline(token.tokens, insideLink),
        });
        break;
      }
      case "link":
        nodes.push({
          kind: "linkLabel",
          target: insideLink ? null : publishedLinkTarget(token.href),
          children: token.autolink
            ? [{ kind: "text", text: token.text }]
            : inline(token.tokens, true),
        });
        break;
      case "image":
        nodes.push({
          kind: "imageDescription",
          target: insideLink ? null : publishedLinkTarget(token.href),
          text: publishedInlineText(inline(token.tokens, true)),
        });
        break;
      case "checkbox":
        // Its list item already owns the task marker.
        break;
      default:
        // HTML and future lexer extensions are always author text.
        appendText(nodes, token.raw);
    }
  }
  return nodes;
}

function taskMarker(item: Tokens.ListItem): string | null {
  const first = item.tokens[0] as MarkedToken | undefined;
  const marker = first?.type === "paragraph" ? first.tokens[0] : first;
  return marker?.type === "checkbox" ? marker.raw.trim() : null;
}

function blocks(tokens: Token[]): PublishedBlock[] {
  const nodes: PublishedBlock[] = [];
  for (const token of tokens as MarkedToken[]) {
    switch (token.type) {
      case "paragraph":
      case "text":
        nodes.push({
          kind: "paragraph",
          children: inline(token.tokens ?? [token]),
        });
        break;
      case "heading":
        nodes.push({
          kind: "heading",
          level: token.depth,
          children: inline(token.tokens),
        });
        break;
      case "blockquote":
        nodes.push({ kind: "quote", blocks: blocks(token.tokens) });
        break;
      case "hr":
        nodes.push({ kind: "rule" });
        break;
      case "code":
        nodes.push({
          kind: "codeBlock",
          language: token.lang?.split(/\s/u, 1)[0] || null,
          text: token.text,
        });
        break;
      case "table": {
        const row = (cells: Tokens.TableCell[]) =>
          cells.map((cell) => inline(cell.tokens));
        nodes.push({
          kind: "table",
          align: token.align,
          header: row(token.header),
          rows: token.rows.map(row),
        });
        break;
      }
      case "list":
        nodes.push({
          kind: "list",
          start: token.ordered ? Number(token.start) : null,
          loose: token.loose,
          items: token.items.map((item: Tokens.ListItem) => ({
            taskMarker: taskMarker(item),
            blocks: blocks(item.tokens),
          })),
        });
        break;
      case "space":
      case "def":
      case "checkbox":
        break;
      default:
        nodes.push({ kind: "literal", text: token.raw });
    }
  }
  return nodes;
}

/** Takes the displayed text of a published post, including an intentionally empty body. */
export function publishedPostDocument(
  { message }: { message: string },
  projection?: Parameters<typeof lexPostMarkdown>[1],
): PublishedBlock[] {
  return blocks(lexPostMarkdown(message, projection));
}

// A card heading keeps one visual text style, with inline links active.
export function publishedHeadingDocument(message: string): PublishedInline[] {
  const heading: PublishedInline[] = [];
  const text = (value: string) => value.replace(/\n/gu, " ");
  function readInlines(nodes: readonly PublishedInline[]) {
    for (const node of nodes) {
      if (node.kind === "linkLabel") {
        heading.push({
          ...node,
          children: [
            { kind: "text", text: text(publishedInlineText(node.children)) },
          ],
        });
      } else if ("children" in node) readInlines(node.children);
      else
        appendText(heading, node.kind === "lineBreak" ? " " : text(node.text));
    }
  }
  function readBlocks(document: readonly PublishedBlock[], tightItem = false) {
    for (const [index, block] of document.entries()) {
      if ("children" in block) readInlines(block.children);
      else if (block.kind === "quote") readBlocks(block.blocks);
      else if (block.kind === "list") {
        for (const item of block.items) readBlocks(item.blocks, !block.loose);
      } else if ("text" in block) appendText(heading, text(block.text));
      else continue;
      // WebApp appends the item separator after a nested tight list.
      const nestedList =
        tightItem &&
        block.kind === "paragraph" &&
        document[index + 1]?.kind === "list";
      if (heading.length && !nestedList) appendText(heading, " ");
    }
  }
  readBlocks(blocks(lexPostHeading(message)));
  const last = heading.at(-1);
  if (last?.kind === "text") last.text = last.text.trimEnd();
  return heading;
}
