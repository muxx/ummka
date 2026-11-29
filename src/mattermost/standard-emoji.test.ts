import { expect, test } from "vitest";
import { findStandardEmoji, searchStandardEmoji } from "./standard-emoji.ts";
import {
  standardEmojiCategories,
  standardEmojiForTone,
} from "./standard-emoji-picker.ts";

test("exact aliases share a glyph while the caller retains the spelling from the post", () => {
  const primary = findStandardEmoji("+1");
  expect(primary).toEqual({ primaryName: "+1", glyph: "👍" });
  expect(findStandardEmoji("thumbsup")).toBe(primary);
  expect(findStandardEmoji("Thumbsup")).toBeUndefined();
});

test("preserves compound Unicode and names that exceed the server's reaction length", () => {
  expect(
    findStandardEmoji("crossed_fingers_medium_light_skin_tone")?.glyph,
  ).toBe("🤞🏼");
  expect(
    findStandardEmoji(
      "hand_with_index_and_middle_fingers_crossed_medium_light_skin_tone",
    )?.primaryName,
  ).toBe("crossed_fingers_medium_light_skin_tone");
  expect(
    findStandardEmoji(
      "man_and_woman_holding_hands_light_skin_tone_medium_light_skin_tone",
    )?.glyph,
  ).toContain("\u200d");
});

test("distinguishes the built-in Mattermost sign from unknown names", () => {
  expect(findStandardEmoji("mattermost")).toEqual({
    primaryName: "mattermost",
    glyph: null,
  });
  for (const name of [
    "",
    "unknown-to-the-standard-list",
    "constructor",
    "__proto__",
    "toString",
  ])
    expect(findStandardEmoji(name)).toBeUndefined();
});

const skinTones = ["1F3FB", "1F3FC", "1F3FD", "1F3FE", "1F3FF"] as const;

test("browses all nine standard sections in WebApp's base order and checks every tone choice", () => {
  const groups = standardEmojiCategories();
  expect(
    groups.map(({ id, emojis }) => [
      id,
      emojis.length,
      emojis[0].primaryName,
      emojis.at(-1)?.primaryName,
    ]),
  ).toEqual([
    ["smileys-emotion", 151, "grinning", "zzz"],
    ["people-body", 347, "handshake", "two_men_holding_hands"],
    ["animals-nature", 140, "monkey_face", "leaves"],
    ["food-drink", 129, "grapes", "amphora"],
    ["travel-places", 215, "earth_africa", "ocean"],
    ["activities", 84, "jack_o_lantern", "knot"],
    ["objects", 250, "eyeglasses", "placard"],
    ["symbols", 220, "atm", "black_square_button"],
    ["flags", 269, "checkered_flag", "flag-wales"],
  ]);
  expect(
    groups[1]?.emojis.slice(63, 67).map((emoji) => emoji.primaryName),
  ).toEqual(["people_hugging", "footprints", "wave", "raised_back_of_hand"]);
  const entries = groups.flatMap((group) => group.emojis);
  const mapped = new Set<string>();
  const bases = new Set<string>();
  for (const entry of entries) {
    expect(bases.has(entry.primaryName)).toBe(false);
    bases.add(entry.primaryName);
    expect(findStandardEmoji(entry.primaryName)).toEqual(entry);
    expect(standardEmojiForTone(entry.primaryName, "default")).toEqual(entry);
    for (const tone of skinTones) {
      const result = standardEmojiForTone(entry.primaryName, tone);
      expect(result).toBeDefined();
      if (result && result.primaryName !== entry.primaryName) {
        expect(result).toBe(findStandardEmoji(result.primaryName));
        expect(result.glyph).toContain(
          String.fromCodePoint(Number.parseInt(tone, 16)),
        );
        expect(mapped.has(result.primaryName)).toBe(false);
        mapped.add(result.primaryName);
      } else {
        expect(result).toEqual(entry);
      }
    }
  }
  expect(mapped.size).toBe(1405);
  expect([...mapped].some((name) => bases.has(name))).toBe(false);
});

test("resolves a base alias to the pinned reaction name and keeps Unicode sequences intact", () => {
  expect(standardEmojiForTone("thumbsup", "default")).toBe(
    findStandardEmoji("+1"),
  );
  expect(
    skinTones.map((tone) => standardEmojiForTone("thumbsup", tone)),
  ).toEqual([
    { primaryName: "+1_light_skin_tone", glyph: "👍🏻" },
    { primaryName: "+1_medium_light_skin_tone", glyph: "👍🏼" },
    { primaryName: "+1_medium_skin_tone", glyph: "👍🏽" },
    { primaryName: "+1_medium_dark_skin_tone", glyph: "👍🏾" },
    { primaryName: "+1_dark_skin_tone", glyph: "👍🏿" },
  ]);
  expect(standardEmojiForTone("woman_technologist", "1F3FF")).toEqual({
    primaryName: "female-technologist_dark_skin_tone",
    glyph: "👩🏿‍💻",
  });
  expect(standardEmojiForTone("point_up", "default")?.glyph).toBe("☝️");
  expect(standardEmojiForTone("point_up", "1F3FB")?.glyph).toBe("☝🏻");
  expect(standardEmojiForTone("tada", "1F3FF")).toBe(findStandardEmoji("tada"));
  expect(standardEmojiForTone("people_holding_hands", "1F3FF")).toBe(
    findStandardEmoji("people_holding_hands"),
  );
  expect(standardEmojiForTone("unknown", "default")).toBeUndefined();
});

test("preserves search order, explicit modifiers and mixed variants outside category browsing", () => {
  expect(
    searchStandardEmoji("thumbsup").map((emoji) => emoji.primaryName),
  ).toEqual([
    "+1",
    "+1_dark_skin_tone",
    "+1_light_skin_tone",
    "+1_medium_dark_skin_tone",
    "+1_medium_light_skin_tone",
    "+1_medium_skin_tone",
  ]);
  expect(findStandardEmoji("thumbsup_dark_skin_tone")).toBe(
    findStandardEmoji("+1_dark_skin_tone"),
  );
  expect(
    findStandardEmoji("couple_light_skin_tone_medium_light_skin_tone"),
  ).toEqual({
    primaryName:
      "man_and_woman_holding_hands_light_skin_tone_medium_light_skin_tone",
    glyph: "👩🏻‍🤝‍👨🏼",
  });
  expect(searchStandardEmoji("skin-tone").map((emoji) => emoji.glyph)).toEqual([
    "🏻",
    "🏼",
    "🏽",
    "🏾",
    "🏿",
  ]);
});
