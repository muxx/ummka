import type { EntryLanguage } from "../entry/language.ts";
import type { ReceivedResultPost } from "../mattermost/received-result-post.ts";
import { attachmentExcerpt } from "./post-attachment-cards.ts";
import {
  type CompactPostText,
  inlineTokenAtCompactBoundary,
} from "./published-post-excerpt.ts";
import { publishedPostPreview } from "./published-post-summary.ts";
import { positiveSearchWords } from "./search-conditions.ts";

export function searchResultPatterns(terms: string) {
  const query = literalPattern(positiveSearchWords(terms));
  const quoted = /"[^"]*"/u.test(terms);
  return {
    file: query,
    post: (matches: readonly string[] | undefined) =>
      matches === undefined || quoted ? query : literalPattern(matches),
  };
}

function literalPattern(words: readonly string[]) {
  const terms = [
    ...new Set(
      words
        .map((word) => word.trim().replace(/\*$/u, "").replace(/\s+/gu, " "))
        .filter(Boolean),
    ),
  ];
  if (!terms.length) return null;
  terms.sort((a, b) => b.length - a.length);
  return new RegExp(
    terms.map((word) => word.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")).join("|"),
    "giu",
  );
}

export function searchPostFragment(
  row: ReceivedResultPost,
  pattern: RegExp | null,
  language: EntryLanguage,
  textEmoticons = true,
) {
  const content = publishedPostPreview(row, { textEmoticons });
  const text = content?.text ?? attachmentExcerpt(row.attachments, language);
  const first = pattern ? text.search(pattern) : -1;
  const from = first < 40 ? 0 : first - 30;
  const { start, end, aroundToken } = searchWindow(text, from, content);
  const parts = markedText(text, pattern, start, end, aroundToken);
  if (start)
    parts.unshift({ text: "…", start: -1, match: false, ellipsis: true });
  if (end < text.length)
    parts.push({ text: "…", start: end, match: false, ellipsis: true });
  return { content, parts };
}

function searchWindow(text: string, from: number, content?: CompactPostText) {
  const aroundToken =
    content &&
    ((index: number) => inlineTokenAtCompactBoundary(content, index));
  const boundary = (index: number) =>
    aroundToken?.(index)?.start ?? codePointBoundary(text, index);
  const start = boundary(from);
  const limit = Math.min(text.length, start + 180);
  const end =
    aroundToken?.(limit)?.token?.kind === "hashtag"
      ? codePointBoundary(text, limit)
      : boundary(limit);
  return { start, end, aroundToken };
}

// A compact excerpt can cut between characters. Keep surrogate pairs intact.
function codePointBoundary(text: string, index: number) {
  const code = text.charCodeAt(index);
  return code >= 0xdc00 && code <= 0xdfff ? index - 1 : index;
}

export function markedText(
  text: string,
  pattern: RegExp | null,
  start = 0,
  end = text.length,
  aroundToken?: (index: number) => { start: number; text: string } | undefined,
) {
  const parts: {
    text: string;
    start: number;
    match: boolean;
    ellipsis?: true;
  }[] = [];
  let at = start;
  if (pattern) {
    for (const hit of text.matchAll(pattern)) {
      if (hit.index >= end) break;
      const hitEnd = hit.index + hit[0].length;
      const lastToken = aroundToken?.(hitEnd);
      const left = Math.max(
        aroundToken?.(hit.index)?.start ?? hit.index,
        start,
      );
      const right = Math.min(
        lastToken ? lastToken.start + lastToken.text.length : hitEnd,
        end,
      );
      if (right <= at) continue;
      if (left < at) {
        parts[parts.length - 1].text += text.slice(at, right);
      } else {
        if (left > at)
          parts.push({ text: text.slice(at, left), start: at, match: false });
        parts.push({ text: text.slice(left, right), start: left, match: true });
      }
      at = right;
    }
  }
  if (at < end)
    parts.push({ text: text.slice(at, end), start: at, match: false });
  return parts;
}
