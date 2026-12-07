import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";

type SourceEmoji = {
  short_name: string;
  short_names: string[];
  unified: string;
  category: string;
  skins?: string[];
  skin_variations?: Record<string, { unified: string }>;
};

const tones = ["1F3FB", "1F3FC", "1F3FD", "1F3FE", "1F3FF"];

function glyph(unified: string) {
  assert.ok(
    typeof unified === "string" &&
      (unified === "" || /^[\dA-F]{4,6}(?:-[\dA-F]{4,6})*$/u.test(unified)),
    "Invalid emoji Unicode sequence.",
  );
  return unified
    ? String.fromCodePoint(
        ...unified.split("-").map((part) => Number.parseInt(part, 16)),
      )
    : "";
}

// Keep the order of the selected indices, even when it jumps back in the directory.
function ranges(indices: number[]) {
  const result: [start: number, end: number][] = [];
  for (const index of indices) {
    const previous = result.at(-1);
    if (previous?.[1] === index) previous[1]++;
    else result.push([index, index + 1]);
  }
  return result;
}

async function directory(path: string) {
  const input: unknown = JSON.parse(await readFile(path, "utf8"));
  assert.ok(Array.isArray(input), "Expected the Mattermost emoji directory.");
  const source = input as SourceEmoji[];
  const seenNames = new Set<string>();
  const indicesByUnicode = new Map<string, number>();
  const categories = new Map<
    string,
    { plain: number[]; skinnable: number[] }
  >();
  const rows = source.map((emoji, index) => {
    const { short_name, short_names, unified, category, skins } = emoji;
    assert.ok(
      Array.isArray(short_names) &&
        short_names.length > 0 &&
        short_names[0] === short_name,
    );
    for (const alias of short_names) {
      assert.ok(
        typeof alias === "string" && alias.length > 0 && !seenNames.has(alias),
        "Missing or duplicate standard emoji alias.",
      );
      seenNames.add(alias);
    }
    assert.ok(typeof category === "string" && category.length > 0);
    assert.ok(
      !indicesByUnicode.has(unified),
      "Duplicate emoji Unicode sequence.",
    );
    indicesByUnicode.set(unified, index);
    if (skins !== undefined) {
      assert.ok(
        Array.isArray(skins) &&
          skins.length &&
          skins.every((skin) => tones.includes(skin)),
      );
      assert.equal(emoji.skin_variations, undefined);
    }
    if (!skins && category !== "component" && category !== "custom") {
      const group = categories.get(category) ?? { plain: [], skinnable: [] };
      (emoji.skin_variations ? group.skinnable : group.plain).push(index);
      categories.set(category, group);
    }
    return [glyph(unified), ...short_names];
  });

  const families = source.flatMap(
    ({ short_name, category, skin_variations }) => {
      if (!skin_variations) return [];
      const members = Object.entries(skin_variations).map(
        ([skin, variation]) => {
          const index = indicesByUnicode.get(variation.unified);
          assert.ok(index !== undefined, `Unknown variation of ${short_name}.`);
          assert.equal(source[index].category, category);
          assert.equal(source[index].skins?.join("-"), skin);
          return [skin, index] as const;
        },
      );
      return [[short_name, Object.fromEntries(members)] as const];
    },
  );
  return {
    rows,
    // The pinned WebApp puts unskinned records first, then the skinnable base records in source order.
    categories: [...categories].map(
      ([category, group]) =>
        [category, ranges([...group.plain, ...group.skinnable])] as const,
    ),
    families,
  };
}

const [baseline, compatible, target, pickerTarget, longNamesTarget] =
  process.argv.slice(2);
const data = await directory(baseline);
assert.deepEqual(
  await directory(compatible),
  data,
  "Review the standard emoji directory for both supported Mattermost versions.",
);
const notice =
  "Adapted by ummka from Mattermost Channels and emoji-datasource. See public/licenses/standard-emoji.txt.";
const variants = data.families.flatMap(([name, choices]) => {
  const indices = tones.map((tone) => choices[tone] ?? null);
  return indices.some((index) => index !== null)
    ? [[name, indices] as const]
    : [];
});
// Keep one record per line for review when updating either source.
await writeFile(
  target,
  [
    "{",
    `  "notice": ${JSON.stringify(notice)},`,
    '  "rows": [',
    data.rows.map((row) => `    ${JSON.stringify(row)}`).join(",\n"),
    "  ]",
    "}",
    "",
  ].join("\n"),
);
await writeFile(
  pickerTarget,
  [
    "{",
    `  "notice": ${JSON.stringify(notice)},`,
    '  "categories": {',
    data.categories
      .map(
        ([id, range]) => `    ${JSON.stringify(id)}: ${JSON.stringify(range)}`,
      )
      .join(",\n"),
    "  },",
    '  "variants": {',
    variants
      .map(
        ([name, indices]) =>
          `    ${JSON.stringify(name)}: ${JSON.stringify(indices)}`,
      )
      .join(",\n"),
    "  }",
    "}",
    "",
  ].join("\n"),
);

// The status projection is synchronous and loads before the full lazy emoji catalog.
await writeFile(
  longNamesTarget,
  JSON.stringify(
    data.rows.flatMap(([, ...names]) =>
      names.filter((name) => name.length > 64),
    ),
    null,
    2,
  ) + "\n",
);
