// Text spellings supported by the Mattermost 10.10.1 and 12.1.0 WebApp.
const aliases = [
  ["slightly_smiling_face", [":)", ":-)"]],
  ["wink", [";)", ";-)"]],
  ["open_mouth", [":o"]],
  ["scream", [":-o"]],
  ["smirk", [":]", ":-]"]],
  ["smile", [":d", ":-d"]],
  ["stuck_out_tongue_closed_eyes", ["x-d"]],
  ["stuck_out_tongue", [":p", ":-p"]],
  ["rage", [":[", ":-[", ":@", ":-@"]],
  ["slightly_frowning_face", [":(", ":-("]],
  ["cry", [":'(", ":'-(", ":`(", ":`-(", ":’(", ":’-("]],
  ["confused", [":/", ":-/"]],
  ["confounded", [":s", ":-s"]],
  ["neutral_face", [":|", ":-|"]],
  ["flushed", [":$", ":-$"]],
  ["mask", [":-x"]],
  ["heart", ["<3"]],
  ["broken_heart", ["</3"]],
] as const;

const entitySpellings: Record<string, readonly string[]> = {
  cry: [":&#x27;(", ":&#39;("],
  heart: ["&lt;3"],
  broken_heart: ["&lt;/3"],
};

const patterns = aliases.map(([name, spellings]) => {
  const choices = [...spellings, ...(entitySpellings[name] ?? [])]
    .map((spelling) => spelling.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"))
    .join("|");
  const separated = String.raw`(?<!\w)\\?(?:${choices})`;
  // An escaped x-d can begin immediately after a word, as in folder\x-d.
  const start =
    name === "stuck_out_tongue_closed_eyes"
      ? String.raw`(?:\\x-d|${separated})`
      : separated;
  const flags = spellings.some((spelling) => /[a-z]/u.test(spelling))
    ? "gi"
    : "g";
  return { name, pattern: new RegExp(String.raw`${start}(?!\w)`, flags) };
});

export function textEmoticons(
  text: string,
  before: string,
  after: string,
  classify: (start: number, end: number) => "literal" | "escaped" | "convert",
) {
  const matches: {
    start: number;
    end: number;
    name: string;
    escaped: boolean;
  }[] = [];
  if (!/[:;<]|x-d/iu.test(text)) return matches;
  const offset = before.length;
  let visible = before + text + after;
  // Keep the WebApp's alias order and mask each replacement at its original offsets.
  for (const { name, pattern } of patterns) {
    visible = visible.replace(pattern, (match, index: number) => {
      const start = index - offset;
      const end = start + match.length;
      if (start < 0 || end > text.length) return match;
      const kind = classify(start, end);
      if (kind === "literal") return match;
      matches.push({ start, end, name, escaped: kind === "escaped" });
      if (kind === "escaped") return match;
      return match.startsWith("\\")
        ? ` ${match.slice(1)}`
        : " ".repeat(match.length);
    });
  }
  return matches.sort((a, b) => a.start - b.start);
}
