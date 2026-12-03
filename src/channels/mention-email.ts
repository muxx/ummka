import { decodeHTMLStrict } from "entities/decode";

// A visible dot-atom can span decoded references and Markdown escape tokens.
// Terminal periods belong to the surrounding prose, including an ellipsis.
const emailDomain =
  /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.*$/iu;
const emailLocalPart =
  /(?:[\p{L}\p{N}\p{M}!#$%&'*+/=?^_`{|}~-]+\.)*[\p{L}\p{N}\p{M}!#$%&'*+/=?^_`{|}~-]+$/u;
const emailQuote = '(?:"|&(?:quot|#0*34|#x0*22);)';
const addressLiteral = String.raw`\[(?:(?:\d{1,3}\.){3}\d{1,3}|IPv6:[a-f0-9:.]+)\]`;
export const possibleEmailQuote = new RegExp(emailQuote, "iu");
const quotedEmail = new RegExp(
  String.raw`${emailQuote}(?:\\[^\r\n]|(?!${emailQuote})[^\\\r\n])*(?:\\)?${emailQuote}@(${addressLiteral}|[a-z0-9._-]+(?::[a-z0-9._-]+)?)`,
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

const hostAtStart = new RegExp(`^(?:${addressLiteral}|[a-z0-9.-]+)`, "iu");

/** Inspect the original line, including the domain past the caret. */
export function insideQuotedSourceEmail(message: string, at: number) {
  const beginning = message.lastIndexOf("\n", at - 1) + 1;
  const newline = message.indexOf("\n", at);
  const line = message.slice(beginning, newline === -1 ? undefined : newline);
  const offset = at - beginning;
  if (possibleEmailQuote.test(line)) {
    for (const span of quotedEmailSpans(line)) {
      if (span.start <= offset && offset < span.end) return true;
    }
  }
  return false;
}

/** The plain local part excludes Markdown delimiters around a mention. */
export function emailAfterLocalPart(prefix: string, sourceAfterAt: string) {
  const word = /^\S*/u.exec(sourceAfterAt)?.[0] ?? "";
  const host = hostAtStart.exec(
    word.replace(encodedPunctuation, decodeEmailPart),
  )?.[0];
  if (!host) return false;
  const decoded = decodeHTMLStrict(prefix);
  return host.startsWith("[")
    ? emailLocalPart.test(decoded.slice(-64))
    : followsEmailLocalPart(decoded, host);
}
