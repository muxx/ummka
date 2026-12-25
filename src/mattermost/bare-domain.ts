import zones from "../../vendor/iana/tlds.json" with { type: "json" };

// IANA root zone, version 2026122500. Refresh from
// https://data.iana.org/TLD/tlds-alpha-by-domain.txt (lowercase, space-separated).
const knownZones = new Set(zones.split(" "));
const fileExtensions = new Set(["md", "sh", "zip", "py", "rs", "java", "mov"]);
// In free text, an ideographic full stop can end a sentence immediately
// before a domain. Keep a recognizable www prefix on the address.
const label = /[\p{L}\p{M}\p{Nd}-]+/u;
const wwwPath = String.raw`www\d{0,3}(?:[.。．｡]${label.source})+(?=(?::\d+)?/)`;
const host = new RegExp(
  String.raw`^(${wwwPath}|(?:www\d{0,3}[。．｡])?${label.source}(?:\.${label.source})+)(?::(\d+))?`,
  "iu",
);
export const fullWidthPunctuation =
  /[\uFF01-\uFF0F\uFF1A-\uFF20\uFF3B-\uFF40\uFF5B-\uFF5E\u3001\u3002\u300C-\u3011]/u;
const space = /\s|&(?:nbsp|#0*160|#[xX]0*[aA]0);/u;
const separator = new RegExp(
  String.raw`${space.source}|[([{"'«“‘「『【：（［｛、，,。．｡—–…]|&(?:quot|apos|laquo|ldquo|lsquo|#34|#39);`,
  "gu",
);
export const domainStops = new RegExp(
  String.raw`${space.source}|[<\\]|!?\[|\x60+|\*+|_+|~~+`,
  "gu",
);
export const afterDomainSeparator = new RegExp(`(?:${separator.source})$`, "u");
const end = new RegExp(
  String.raw`^(?:$|${space.source}|[/?#<>()[\]{}"'«»“”‘’｡,—–…]|${fullWidthPunctuation.source}|&(?:quot|apos|raquo|rdquo|rsquo|#34|#39);|[.!?:;*_~]+(?=$|[\s<>)\]}"'»”’]))`,
  "u",
);

export function nextDomain(source: string) {
  for (const boundary of source.matchAll(separator)) {
    const start = boundary.index + boundary[0].length;
    if (source.startsWith("](", start - 2)) continue;
    if (bareDomain(source.slice(start))) return start;
  }
  return source.length;
}

/** Match only the authority. Markdown still owns the path and its punctuation. */
export function bareDomain(source: string) {
  const match = host.exec(source);
  if (!match || !end.test(source.slice(match[0].length))) return;
  const [authority, name, port] = match;
  if (port && Number(port) > 65535) return;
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
  if (!knownZones.has(zone)) return;
  const suffix = source[authority.length];
  if (
    fileExtensions.has(zone) &&
    suffix !== "/" &&
    !/^www\d{0,3}[.。．｡]/iu.test(name)
  )
    return;
  return authority;
}

// A selection can turn a literal (e.g. part of a path) into a standalone
// domain. Escape the last dot so the quote retains the original meaning.
const domainsInText = new RegExp(
  String.raw`(?<![\p{L}\p{M}\p{Nd}.-])${host.source.slice(1)}`,
  "giu",
);
export function escapeBareDomains(value: string) {
  return value.replace(domainsInText, (candidate) =>
    bareDomain(candidate)
      ? candidate.replace(/\.(?=[^.]+$)/u, "&#46;")
      : candidate,
  );
}
