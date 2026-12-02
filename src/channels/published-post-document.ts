import { decodeHTMLStrict } from "entities/decode";
import type { MarkedToken, Token, Tokens } from "marked";
import {
  emojiShortcodePattern,
  lexPostHeading,
  lexPostMarkdown,
} from "../mattermost/post-markdown-lexer.ts";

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
      items: { taskMarker: string | null; blocks: PublishedBlock[] }[];
    };

// Keep the full 12.1 remote handle until its visible boundary is checked.
const authoredMention = /@([A-Za-z0-9._-]+(?::[A-Za-z0-9._-]+)?)/u;
const authoredPattern = new RegExp(
  `${emojiShortcodePattern.source}|${authoredMention.source}`,
  "gu",
);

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

function adjacentToWord(text: string) {
  let end = text.length;
  while (text[end - 1] === "_") end--;
  return /[\p{L}\p{N}\p{M}@]$/u.test(text.slice(Math.max(0, end - 2), end));
}

// A visible dot-atom can span decoded references and Markdown escape tokens.
// Terminal periods belong to the surrounding prose, including an ellipsis.
const emailDomain =
  /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.*$/iu;
const emailLocalPart =
  /(?:[\p{L}\p{N}\p{M}!#$%&'*+/=?^_`{|}~-]+\.)*[\p{L}\p{N}\p{M}!#$%&'*+/=?^_`{|}~-]+$/u;
const emailQuote = '(?:"|&(?:quot|#0*34|#x0*22);)';
const addressLiteral = String.raw`\[(?:(?:\d{1,3}\.){3}\d{1,3}|IPv6:[a-f0-9:.]+)\]`;
const possibleEmailQuote = new RegExp(emailQuote, "iu");
const quotedEmail = new RegExp(
  String.raw`${emailQuote}(?:\\[^\r\n]|(?!${emailQuote})[^\\\r\n])*(?:\\)?${emailQuote}@(${addressLiteral}|[a-z0-9._-]+(?::[a-z0-9._-]+)?)`,
  "giu",
);

function followsEmailLocalPart(prefix: string, handle: string) {
  if (!emailDomain.test(handle)) return false;
  // An email local part is at most 64 octets.
  const suffix = prefix.slice(-64);
  return emailLocalPart.test(suffix);
}

function continuesMention(
  source: string,
  end: number,
  tokens: readonly MarkedToken[],
  next: number,
) {
  const suffix = source.slice(end);
  let visible = suffix.startsWith("&") ? decodeHTMLStrict(suffix) : suffix;
  while (/^[.:_-]*$/u.test(visible)) {
    const token = tokens[next++];
    if (token?.type === "escape") visible = token.text;
    else if (token?.type === "text")
      visible = token.escaped ? token.raw : decodeHTMLStrict(token.raw);
    else return false;
  }
  return /^[.:_-]*[\p{L}\p{N}\p{M}]/u.test(visible);
}

function appendAuthoredText(
  nodes: PublishedInline[],
  source: string,
  insideLink: boolean,
  continues: (end: number) => boolean,
  inQuotedEmail: (start: number) => boolean,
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
    append(source.slice(start, index));
    start = index + text.length;
    const previous = nodes.at(-1);
    const prefix = previous?.kind === "text" ? previous.text : "";
    if (
      inQuotedEmail(index) ||
      (handle &&
        (insideLink ||
          adjacentToWord(prefix) ||
          followsEmailLocalPart(prefix, handle) ||
          continues(start)))
    ) {
      append(text);
      continue;
    }
    nodes.push(
      emoji
        ? { kind: "emoji", name: emoji, text }
        : { kind: "mention", handle: handle.toLowerCase(), text },
    );
  }
  append(source.slice(start));
}

function quotedEmailAt(inlines: readonly Token[]) {
  if (!inlines.some(({ raw }) => possibleEmailQuote.test(raw))) return;
  const offsets = new Map<MarkedToken, number>();
  const chunks: string[] = [];
  let length = 0;
  function collect(tokens: readonly Token[]) {
    for (const token of tokens as readonly MarkedToken[]) {
      if (
        token.type === "strong" ||
        token.type === "em" ||
        token.type === "del"
      ) {
        collect(token.tokens);
        continue;
      }
      let raw = "\n";
      if (
        (token.type === "text" && !token.escaped) ||
        (token.type === "link" && token.autolink)
      ) {
        // An implicit link can split the raw local part. Include its source
        // before deciding which pieces of authored text can become actions.
        offsets.set(token, length);
        raw = token.raw;
      } else if (token.type === "escape") {
        // Keep the escape so a quoted pair cannot end an address early.
        raw = token.raw;
      }
      chunks.push(raw);
      length += raw.length;
    }
  }
  collect(inlines);
  const raw = chunks.join("");
  const rawOffsets: number[] = [];
  let visible = "";
  // Markdown escapes and HTML entities change offsets in the displayed domain.
  // Keep the address scanner's ranges in the coordinate space of the lexer.
  for (const match of raw.matchAll(
    /&(?:#[0-9]+|#x[\da-f]+|[a-z][a-z0-9]+);|\\[!-/:-@[-`{-~]|[\s\S]/giu,
  )) {
    const part = match[0];
    const text = part.startsWith("&")
      ? decodeHTMLStrict(part)
      : part.startsWith("\\") &&
          part.length === 2 &&
          !['"', "\\"].includes(part[1])
        ? part[1]
        : part;
    for (let i = 0; i < text.length; i++) rawOffsets.push(match.index);
    visible += text;
  }
  rawOffsets.push(raw.length);
  const addresses = visible.matchAll(quotedEmail);
  let address = addresses.next().value;
  return (token: MarkedToken, index: number) => {
    const offset = offsets.get(token);
    if (offset === undefined) return false;
    const start = offset + index;
    while (address && start >= rawOffsets[address.index + address[0].length])
      address = addresses.next().value;
    return (
      !!address &&
      start >= rawOffsets[address.index] &&
      (address[1].startsWith("[") || emailDomain.test(address[1]))
    );
  };
}

// Marked also types optional extension nodes. Our shared lexer uses only its built-in grammar.
function inline(
  tokens: Token[],
  insideLink = false,
  inQuotedEmail = quotedEmailAt(tokens),
): PublishedInline[] {
  const nodes: PublishedInline[] = [];
  const inlines = tokens as MarkedToken[];
  let rawLink = false;
  for (const [index, token] of inlines.entries()) {
    const linked = insideLink || rawLink;
    // Escapes can split visible words across lexer tokens. Only plain text
    // supplies those boundaries, and only authored text supplies mentions.
    if (token.type === "text") {
      if (token.escaped) appendText(nodes, token.raw);
      else
        appendAuthoredText(
          nodes,
          token.raw,
          linked,
          (end) => continuesMention(token.raw, end, inlines, index + 1),
          (index) => inQuotedEmail?.(token, index) ?? false,
        );
      continue;
    }
    if (token.type === "escape") {
      appendText(nodes, token.text);
      continue;
    }
    switch (token.type) {
      case "html":
        if ("inLink" in token) rawLink = token.inLink;
        appendText(nodes, token.raw);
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
          children: inline(token.tokens, linked, inQuotedEmail),
        });
        break;
      }
      case "link":
        if (token.autolink && inQuotedEmail?.(token, 0)) {
          appendText(nodes, token.text);
        } else {
          nodes.push({
            kind: "linkLabel",
            target: linked ? null : publishedLinkTarget(token.href),
            children: token.autolink
              ? [{ kind: "text", text: token.text }]
              : inline(token.tokens, true),
          });
        }
        break;
      case "image":
        nodes.push({
          kind: "imageDescription",
          target: linked ? null : publishedLinkTarget(token.href),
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

type DisplayedPost = { message: string };
export function hasPublishedMessage(post: object): post is DisplayedPost {
  return "message" in post && typeof post.message === "string";
}
const documents = new WeakMap<
  DisplayedPost,
  { message: string; document: PublishedBlock[] }
>();

/** Takes the displayed text of a published post, including an intentionally empty body. */
export function publishedPostDocument(
  post: DisplayedPost,
  projection: Parameters<typeof lexPostMarkdown>[1] = "channels",
): PublishedBlock[] {
  const { message } = post;
  if (projection !== "channels")
    return blocks(lexPostMarkdown(message, projection));
  const cached = documents.get(post);
  if (cached?.message === message) return cached.document;
  const document = blocks(lexPostMarkdown(message, projection));
  documents.set(post, { message, document });
  return document;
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
      } else if (node.kind === "mention" || node.kind === "emoji")
        heading.push(node);
      else if ("children" in node) readInlines(node.children);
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
