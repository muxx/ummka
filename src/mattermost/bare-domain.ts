import zones from "../../vendor/iana/tlds.json" with { type: "json" };

// IANA root zone, version 2026122500. Refresh from
// https://data.iana.org/TLD/tlds-alpha-by-domain.txt (lowercase, space-separated).
const knownZones = new Set(zones.split(" "));
const fileExtensions = new Set(["md", "sh", "zip", "py", "rs", "java", "mov"]);

// IDNA contextual punctuation (RFC 5892, Appendix A). URL handles joiners.
const label =
  /(?:[\p{L}\p{M}\p{Nd}\p{Join_Control}-]|(?<=l)·(?=l)|͵(?=\p{Script=Greek})|(?<=\p{Script=Hebrew})[׳״]|[・･])+/u;
// Distinguish a stop after running CJK prose from a separator inside
// a host. Katakana names with paths keep the legacy full authority.
const afterProse = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Hangul}]/u;
function hostPattern(stops: string) {
  const firstDot = String.raw`(?:[.．]|(?<!${afterProse.source})[${stops}])`;
  return String.raw`${label.source}${firstDot}${label.source}(?:[.．${stops}]${label.source})*`;
}
const pathHost = String.raw`${hostPattern("。｡")}(?=(?::\d+)?/)`;
const plainHost = String.raw`(?:www\d{0,3}。)?${hostPattern("｡")}`;
const simple = new RegExp(String.raw`^(${plainHost})(?::(\d+))?`, "iu");
const host = new RegExp(
  String.raw`^(${pathHost}|${plainHost})(?::(\d+))?`,
  "iu",
);
export const fullWidthPunctuation =
  /[\uFF01-\uFF0F\uFF1A-\uFF20\uFF3B-\uFF40\uFF5B-\uFF5E\u3001\u3002\u300C-\u3011]/u;
export const space =
  /\s|&(?:nbsp|NonBreakingSpace|Tab|NewLine|ensp|emsp|thinsp|#0*(?:9|1[0-3]|32|160)|#[xX]0*(?:9|[a-dA-D]|20|[aA]0));/u;
const quote =
  /&(?:quot|QUOT|apos|[lr]aquo|[lr][ds]quo|#0*(?:34|39|171|187|821[67]|822[01])|#[xX]0*(?:22|27|[aAbB][bB]|201[89cCdD]));/u;
const separator = new RegExp(
  String.raw`${space.source}|[([{"'«“‘「『【：（［｛、，,。｡—–…]|${quote.source}`,
  "gu",
);
export const encodedBoundary = new RegExp(
  `^(?:${space.source}|${quote.source})`,
  "u",
);
export const afterDomainSeparator = new RegExp(`(?:${separator.source})$`, "u");
const end = new RegExp(
  String.raw`^(?:$|${space.source}|[/?#<>()[\]{}"'«»“”‘’｡,—–…]|${fullWidthPunctuation.source}|${quote.source}|[.!?:;*_~]+(?=$|[\s<>)\]}"'»”’]))`,
  "u",
);

// After a slash, dots and punctuation belong to a path component. Resume
// looking for a domain in prose after the next word break.
const pathPart = String.raw`[/\\](?:(?!${space.source})[^</\\])*`;
export const endsInPath = new RegExp(`${pathPart}$`, "u");
// Never restart inside the host of an email, mention or hashtag.
const prose = new RegExp(
  String.raw`${pathPart}|[@#~]${label.source}(?:[_.。．｡]+${label.source})*|${separator.source}`,
  "gu",
);
export function nextDomain(source: string) {
  for (const boundary of source.matchAll(prose)) {
    if (/^[/\\@#~]/u.test(boundary[0])) continue;
    const start = boundary.index + boundary[0].length;
    if (source.startsWith("](", start - 2)) continue;
    if (bareDomain(source.slice(start))) return start;
  }
  return source.length;
}

/** Match only the authority. Markdown still owns the path and its punctuation. */
export function bareDomain(source: string) {
  // Bound the lookahead for a slash even in a long run of dotted words.
  const head = source.slice(0, 512);
  const match = (head.includes("/") ? host : simple).exec(head);
  if (!match || !end.test(source.slice(match[0].length))) return;
  const [authority, name, port] = match;
  if (port && Number(port) > 65535) return;
  if (
    /[・･]/u.test(name) &&
    name
      .split(/[.。．｡]/u)
      .some(
        (part) =>
          /[・･]/u.test(part) &&
          !/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(part),
      )
  )
    return;
  let ascii = name.toLowerCase();
  if (/[^a-z0-9.-]/u.test(ascii)) {
    try {
      ascii = new URL("https://" + name).hostname;
    } catch {
      return;
    }
  }
  if (
    ascii.length > 253 ||
    ascii
      .split(".")
      .some(
        (label) =>
          !label ||
          label.length > 63 ||
          label.startsWith("-") ||
          label.endsWith("-"),
      )
  )
    return;
  const zone = ascii.slice(ascii.lastIndexOf(".") + 1);
  const path = source[authority.length] === "/";
  const www = /^www\d{0,3}[.。．｡]/iu.test(name);
  // The legacy host/path form also accepts private zones. Preserve
  // the whole name before any internal Unicode dot can split it.
  const legacyPath = path && (www || /[.。．｡][\p{L}\p{M}]{2,4}$/u.test(name));
  if (!knownZones.has(zone) && !legacyPath) return;
  if (fileExtensions.has(zone) && !path && !www) return;
  return authority;
}

// A selection can turn a literal (e.g. part of a path) into a standalone
// domain. Escape every separator so no part of the name becomes a link.
const domainsInText = new RegExp(
  String.raw`(?<![\p{L}\p{M}\p{Nd}.-])${host.source.slice(1)}/?`,
  "giu",
);
export function escapeBareDomains(value: string) {
  return value.replace(domainsInText, (candidate) =>
    bareDomain(candidate)
      ? candidate.replace(/[.。．｡]/gu, (dot) => `&#${dot.charCodeAt(0)};`)
      : candidate,
  );
}
