import { expect, test } from "vitest";
import { standardEmojiCategories } from "../mattermost/standard-emoji-picker.ts";
import {
  type EmojiGridEntry,
  type EmojiGridGroup,
  emojiCell,
  emojiGridLayout,
  emojiGroupAt,
  emojiMove,
  emojiPosition,
  emojiScrollTop,
  emojiWindow,
} from "./emoji-grid-layout.ts";

const standard = standardEmojiCategories().map(({ id, emojis }) => ({
  id,
  title: id,
  entries: emojis.map(({ primaryName, glyph }) => ({
    kind: "standard" as const,
    name: primaryName,
    glyph,
    aliases: [],
  })),
}));

function sources(count: number): EmojiGridGroup[] {
  const remote = Array.from(
    { length: count },
    (_, index): EmojiGridEntry => ({
      kind: "custom",
      id: String(index),
      name: `server_${index}`,
    }),
  );
  return [
    { id: "recent", title: "Recent", entries: [], tail: true },
    { id: "custom", title: "Custom", entries: remote, tail: true },
    ...standard,
  ];
}

test("indexes every standard emoji and bounds each rendered window, including at Flags", () => {
  const groups = sources(240);
  for (const [columns, size] of [
    [9, 36],
    [8, 44],
    [7, 44],
  ]) {
    const layout = emojiGridLayout(groups, columns, size, 238);
    expect(layout.sections).toHaveLength(11);
    expect(
      layout.sections
        .slice(2)
        .reduce((total, group) => total + group.entries.length, 0),
    ).toBe(1805);
    const start = emojiCell(layout.sections[1], 0);
    const last = start && emojiMove(layout, start, "End", 238);
    expect(last?.entry.name).toBe("flag-wales");
    for (let top = 0; top < layout.height; top += 137) {
      const visibleCells =
        layout.sections.flatMap((section) =>
          emojiWindow(layout, section, top, 238, last),
        ).length * columns;
      expect(visibleCells).toBeLessThanOrEqual(126);
    }
  }
});

test("keeps the visible standard row after earlier custom pages and preserves offsets in Custom", () => {
  const before = emojiGridLayout(sources(48), 9, 36, 238);
  const after = emojiGridLayout(sources(95), 9, 36, 238);
  const flags = before.sections.at(-1);
  if (!flags) throw Error("Missing Flags");
  const top = flags.gridStart + 9 * 36 + 13;
  const anchor = emojiPosition(before, top);
  expect(anchor?.group).toBe("flags");
  const restored = emojiScrollTop(after, anchor);
  expect(restored - top).toBe(180);
  expect(emojiPosition(after, restored)).toEqual(anchor);
  const customTop = before.sections[1].gridStart + 77;
  expect(emojiScrollTop(after, emojiPosition(before, customTop))).toBe(
    customTop,
  );
});

test("crosses a group boundary by logical row, regardless of mounted cells", () => {
  const layout = emojiGridLayout(sources(2), 9, 36, 238);
  const customEnd = emojiCell(layout.sections[1], 1);
  if (!customEnd) throw Error("Missing custom cell");
  const next = emojiMove(layout, customEnd, "ArrowRight", 238);
  expect(next?.entry.name).toBe("grinning");
  expect(next && emojiMove(layout, next, "ArrowLeft", 238)?.entry.name).toBe(
    "server_1",
  );
  const flags = layout.sections.at(-1);
  expect(flags && emojiGroupAt(layout, flags.start)?.id).toBe("flags");
});
