import { decodeHTMLStrict } from "entities/decode";
import type { MarkedToken, Token, Tokens } from "marked";
import { lexPostMarkdown } from "../mattermost/post-markdown-lexer.ts";

import { publishedLinkTarget } from "./published-link-target.ts";

type Destination = ReturnType<typeof publishedLinkTarget>;
export type PublishedInline =
  | { kind: "text" | "code"; text: string }
  | { kind: "emoji"; name: string; text: string }
  | { kind: "mention"; handle: string; text: string }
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
      items: { checked: boolean | null; blocks: PublishedBlock[] }[];
    };

// Recognize the 12.1 remote handle syntax as a whole. Its local prefix is
// never enough to resolve a person. Only authored Markdown text is examined.
const authoredPattern =
  /(?<!\w):([\w+-]+):(?!\w)|@([A-Za-z0-9._-]+(?::[A-Za-z0-9._-]+)?)(?![\p{L}\p{N}]|:[A-Za-z0-9._-])/gu;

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

function plainText(nodes: PublishedInline[]): string {
  return nodes
    .map((node) => {
      if ("children" in node) return plainText(node.children);
      return node.kind === "lineBreak" ? "\n" : node.text;
    })
    .join("");
}

function adjacentToWord(source: string, index: number, start: number) {
  while (index > start && source[index - 1] === "_") index--;
  const adjacent = source.slice(Math.max(start, index - 2), index);
  const prefix = adjacent.endsWith(";")
    ? decodeHTMLStrict(source.slice(start, index))
    : adjacent;
  return /[\p{L}\p{N}\p{M}@]_*$/u.test(prefix);
}

function continuesAfterEntity(source: string, end: number) {
  if (source[end] !== "&") return false;
  return /^[.:_-]*[\p{L}\p{N}\p{M}]/u.test(decodeHTMLStrict(source.slice(end)));
}

function appendAuthoredText(
  nodes: PublishedInline[],
  source: string,
  insideLink: boolean,
) {
  const append = (text: string) => {
    for (const [index, line] of decodeHTMLStrict(text).split("\n").entries()) {
      if (index > 0) nodes.push({ kind: "lineBreak" });
      appendText(nodes, line);
    }
  };
  let start = 0;
  for (const { 0: text, 1: emoji, 2: handle, index } of source.matchAll(
    authoredPattern,
  )) {
    if (
      handle &&
      (insideLink ||
        adjacentToWord(source, index, start) ||
        continuesAfterEntity(source, index + text.length))
    )
      continue;
    append(source.slice(start, index));
    nodes.push(
      emoji
        ? { kind: "emoji", name: emoji, text }
        : { kind: "mention", handle: handle.toLowerCase(), text },
    );
    start = index + text.length;
  }
  append(source.slice(start));
}

// Marked also types optional extension nodes. Our shared lexer uses only its built-in grammar.
function inline(tokens: Token[], insideLink = false): PublishedInline[] {
  const nodes: PublishedInline[] = [];
  let rawLink = false;
  for (const token of tokens as MarkedToken[]) {
    const linked = insideLink || rawLink;
    switch (token.type) {
      case "text":
        if (token.escaped) appendText(nodes, token.raw);
        else appendAuthoredText(nodes, token.raw, linked);
        break;
      case "html":
        if ("inLink" in token) rawLink = token.inLink;
        appendText(nodes, token.raw);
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
          children: inline(token.tokens, linked),
        });
        break;
      }
      case "link":
        nodes.push({
          kind: "linkLabel",
          target: linked ? null : publishedLinkTarget(token.href),
          children: token.autolink
            ? [{ kind: "text", text: token.text }]
            : inline(token.tokens, true),
        });
        break;
      case "image":
        nodes.push({
          kind: "imageDescription",
          target: linked ? null : publishedLinkTarget(token.href),
          text: plainText(inline(token.tokens, true)),
        });
        break;
      case "checkbox":
        // Its list item already owns the checked state.
        break;
      default:
        // HTML and future lexer extensions are always author text.
        appendText(nodes, token.raw);
    }
  }
  return nodes;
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
            checked: item.checked ?? null,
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

type DisplayedPost = { message: string };
export function hasPublishedMessage(post: object): post is DisplayedPost {
  return "message" in post && typeof post.message === "string";
}
const documents = new WeakMap<
  DisplayedPost,
  { message: string; document: PublishedBlock[] }
>();

/** Takes the displayed text of a published post, including an intentionally empty body. */
export function publishedPostDocument(post: DisplayedPost): PublishedBlock[] {
  const { message } = post;
  const cached = documents.get(post);
  if (cached?.message === message) return cached.document;
  const document = blocks(lexPostMarkdown(message));
  documents.set(post, { message, document });
  return document;
}
