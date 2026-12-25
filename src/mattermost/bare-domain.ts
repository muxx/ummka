import zones from "../../vendor/iana/tlds.json" with { type: "json" };

// IANA root zone, version 2026122500. Refresh from
// https://data.iana.org/TLD/tlds-alpha-by-domain.txt (lowercase, space-separated).
const knownZones = new Set(zones.split(" "));
const fileExtensions = new Set(["md", "sh", "zip", "py", "rs", "java", "mov"]);
const host = /^([\p{L}\p{M}\d-]+(?:[.。．｡][\p{L}\p{M}\d-]+)+)(?::(\d+))?/u;
const end =
  /^(?:$|[\s/?#<>()[\]{}"'«»“”‘’、，。！？,]|[.!?:;*_~]+(?=$|[\s<>)\]}"'»”’]))/u;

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
    !/^www\d{0,3}\./iu.test(name)
  )
    return;
  return authority;
}

// A selection can turn a literal (e.g. part of a path) into a standalone
// domain. Escape the last dot so the quote retains the original meaning.
const domainsInText = new RegExp(
  String.raw`(?<![\p{L}\p{M}\d.。．｡-])${host.source.slice(1)}`,
  "gu",
);
export function escapeBareDomains(value: string) {
  return value.replace(domainsInText, (candidate) =>
    bareDomain(candidate)
      ? candidate.replace(
          /[.。．｡](?=[^.。．｡]+$)/u,
          (dot) => `&#${dot.charCodeAt(0)};`,
        )
      : candidate,
  );
}
