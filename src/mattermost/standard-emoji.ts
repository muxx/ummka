import directory from "../../vendor/emoji/standard.json" with { type: "json" };

type StandardEmoji = {
  readonly primaryName: string;
  readonly glyph: string | null;
};

let byName: Map<string, StandardEmoji> | undefined;

export function findStandardEmoji(name: string): StandardEmoji | undefined {
  if (!byName) {
    byName = new Map();
    for (const [glyph, ...names] of directory.rows) {
      const record = { primaryName: names[0], glyph: glyph || null };
      for (const alias of names) byName.set(alias, record);
    }
  }
  return byName.get(name);
}

export function searchStandardEmoji(term: string) {
  const ranked = [];
  for (const [glyph, primaryName, ...aliases] of directory.rows) {
    if (!glyph) continue;
    const names = [primaryName, ...aliases];
    const match =
      names.find((name) => name.startsWith(term)) ??
      names.find((name) => name.includes(term));
    if (match !== undefined)
      ranked.push({ primaryName, glyph, aliases, match });
  }
  if (term)
    ranked.sort(
      (a, b) =>
        Number(b.match.startsWith(term)) - Number(a.match.startsWith(term)) ||
        a.match.localeCompare(b.match, "en"),
    );
  return ranked;
}
