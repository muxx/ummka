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

export function* quotedEmailSpans(text: string) {
  for (const match of text.matchAll(quotedEmail)) {
    if (match[1].startsWith("[") || emailDomain.test(match[1]))
      yield { start: match.index, end: match.index + match[0].length };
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
  const host = hostAtStart.exec(sourceAfterAt)?.[0];
  if (!host) return false;
  const decoded = decodeHTMLStrict(prefix);
  return host.startsWith("[")
    ? emailLocalPart.test(decoded.slice(-64))
    : followsEmailLocalPart(decoded, host);
}
