import { decodeHTMLStrict } from "entities/decode";
import { type MarkedToken, marked, type Token } from "marked";

// A visible dot-atom can span decoded references and Markdown escape tokens.
// Terminal periods belong to the surrounding prose, including an ellipsis.
const domainDot = "[.。．｡]";
const domainLabel = String.raw`[\p{L}\p{N}](?:[\p{L}\p{N}\p{M}-]*[\p{L}\p{N}\p{M}])?`;
const domainCandidate = String.raw`[\p{L}\p{N}\p{M}._。．｡-]+`;
const emailDomain = new RegExp(
  `^(?:${domainLabel}${domainDot})+${domainLabel}${domainDot}*$`,
  "u",
);
const emailLocalPart =
  /(?:[\p{L}\p{N}\p{M}!#$%&'*+/=?^_`{|}~-]+\.)*[\p{L}\p{N}\p{M}!#$%&'*+/=?^_`{|}~-]+$/u;
const emailQuote = '(?:"|&(?:quot|#0*34|#x0*22);)';
const addressLiteral = String.raw`\[(?:(?:\d{1,3}\.){3}\d{1,3}|IPv6:[a-f0-9:.]+)\]`;
export const possibleEmailQuote = new RegExp(emailQuote, "iu");
const quotedEmail = new RegExp(
  String.raw`${emailQuote}(?:\\[^\r\n]|(?!${emailQuote})[^\\\r\n])*(?:\\)?${emailQuote}@(${addressLiteral}|${domainCandidate}(?::${domainCandidate})?)`,
  "giu",
);

export function followsEmailLocalPart(prefix: string, handle: string) {
  if (!emailDomain.test(handle)) return false;
  // An email local part is at most 64 octets.
  const suffix = prefix.slice(-64);
  return emailLocalPart.test(suffix);
}

const encodedPunctuation =
  /&(?:#[0-9]+|#x[\da-f]+|[a-z][a-z0-9]+);|\\[!-/:-@[-`{-~]/giu;

function decodeEmailPart(part: string) {
  if (part.startsWith("&")) return decodeHTMLStrict(part);
  // A quoted pair stays intact until the quoted local part has been scanned.
  return ['"', "\\"].includes(part[1]) ? part : part[1];
}

/** Return source offsets even when Markdown escapes and entities change length. */
export function* quotedEmailSpans(source: string) {
  const rawOffsets: number[] = [];
  let visible = "";
  let end = 0;
  for (const match of source.matchAll(encodedPunctuation)) {
    visible += source.slice(end, match.index);
    for (let i = end; i < match.index; i++) rawOffsets.push(i);
    const decoded = decodeEmailPart(match[0]);
    visible += decoded;
    for (let i = 0; i < decoded.length; i++) rawOffsets.push(match.index);
    end = match.index + match[0].length;
  }
  visible += source.slice(end);
  for (let i = end; i <= source.length; i++) rawOffsets.push(i);
  for (const match of visible.matchAll(quotedEmail)) {
    if (match[1].startsWith("[") || emailDomain.test(match[1]))
      yield {
        start: rawOffsets[match.index],
        end: rawOffsets[match.index + match[0].length],
      };
  }
}

const hostAtStart = new RegExp(
  `^(?:${addressLiteral}|${domainCandidate})`,
  "iu",
);

/** Inline formatting belongs to the address. Code, links and line breaks separate it. */
export function inlineEmailSource(
  inlines: readonly Token[],
  offsets?: Map<MarkedToken, number>,
) {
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
        offsets?.set(token, length);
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
  return chunks.join("");
}

/** Find the marked @ in the same inline context used for a published post. */
export function insideSourceEmail(
  tokens: Token[],
  term: string,
  marker: string,
) {
  let found = false;
  function inspect(inlines: Token[]) {
    const source = inlineEmailSource(inlines);
    const at = source.indexOf(term + marker);
    if (at < 0) return;
    const unmarked = source.replace(marker, "");
    if (
      unmarked[at] === "@" &&
      emailAfterLocalPart(unmarked.slice(0, at), unmarked.slice(at + 1))
    ) {
      found = true;
      return;
    }
    if (!possibleEmailQuote.test(unmarked)) return;
    for (const span of quotedEmailSpans(unmarked)) {
      if (span.start <= at && at < span.end) {
        found = true;
        break;
      }
    }
  }
  marked.walkTokens(tokens, (token) => {
    if (found || !token.raw.includes(marker)) return;
    if (token.type === "table") {
      for (const row of [token.header, ...token.rows]) {
        for (const cell of row)
          if (cell.text.includes(marker)) inspect(cell.tokens);
      }
    } else if ("tokens" in token && token.tokens) inspect(token.tokens);
  });
  return found;
}

/** The plain local part excludes Markdown delimiters around a mention. */
function emailAfterLocalPart(prefix: string, sourceAfterAt: string) {
  const word = /^\S*/u.exec(sourceAfterAt)?.[0] ?? "";
  const host = hostAtStart.exec(
    word.replace(encodedPunctuation, decodeEmailPart),
  )?.[0];
  if (!host) return false;
  const decoded = prefix.replace(encodedPunctuation, decodeEmailPart);
  return host.startsWith("[")
    ? emailLocalPart.test(decoded.slice(-64))
    : followsEmailLocalPart(decoded, host);
}
