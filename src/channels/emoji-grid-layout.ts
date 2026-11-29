export type EmojiPaletteReference =
  | { kind: "standard"; name: string }
  | { kind: "custom"; id: string; name: string };

export type EmojiGridEntry =
  | (Extract<EmojiPaletteReference, { kind: "standard" }> & {
      glyph: string;
      aliases: readonly string[];
    })
  | Extract<EmojiPaletteReference, { kind: "custom" }>;

export type EmojiGridGroup = {
  id: string;
  title: string;
  entries: readonly EmojiGridEntry[];
  tail?: boolean;
};

export function emojiKey(entry: EmojiGridEntry) {
  return entry.kind === "standard"
    ? `standard-${entry.name}`
    : `custom-${entry.id}`;
}

export function emojiGridLayout(
  groups: readonly EmojiGridGroup[],
  columns: number,
  rowHeight: number,
  viewportHeight: number,
) {
  const headingHeight = 28;
  let start = 0;
  let rowIndex = 0;
  const sections = groups.map((group) => {
    const rows = Math.ceil(group.entries.length / columns);
    const section = {
      ...group,
      rows,
      start,
      gridStart: start + headingHeight,
      firstRow: rowIndex,
      cells: new Map(
        group.entries.map((entry, index) => [emojiKey(entry), index]),
      ),
    };
    rowIndex += rows;
    start =
      section.gridStart + (rows + Number(Boolean(group.tail))) * rowHeight;
    return { ...section, height: start - section.start };
  });
  const endSpace = Math.max(
    0,
    viewportHeight - (sections.at(-1)?.height ?? viewportHeight),
  );
  return {
    sections,
    columns,
    rowHeight,
    height: start + endSpace,
    endSpace,
    rowCount: rowIndex,
  };
}

type Layout = ReturnType<typeof emojiGridLayout>;
type Section = Layout["sections"][number];
export type EmojiGridPosition = { group: string; key?: string; offset: number };
export type EmojiCell = {
  section: Section;
  index: number;
  entry: EmojiGridEntry;
};

export function emojiGroupAt(layout: Layout, top: number) {
  let index = layout.sections.length - 1;
  while (index > 0 && layout.sections[index].start > top + 1) index--;
  return layout.sections[index];
}

export function emojiPosition(
  layout: Layout,
  top: number,
): EmojiGridPosition | undefined {
  const section = emojiGroupAt(layout, top);
  if (!section) return;
  const row = Math.floor((top - section.gridStart) / layout.rowHeight);
  const entry = row >= 0 ? section.entries[row * layout.columns] : undefined;
  return {
    group: section.id,
    key: entry && emojiKey(entry),
    offset: entry
      ? top - section.gridStart - row * layout.rowHeight
      : top - section.start,
  };
}

export function emojiScrollTop(layout: Layout, position?: EmojiGridPosition) {
  const section = layout.sections.find(({ id }) => id === position?.group);
  if (!section || !position) return 0;
  const index =
    position.key === undefined ? undefined : section.cells.get(position.key);
  return (
    (index === undefined
      ? section.start
      : section.gridStart +
        Math.floor(index / layout.columns) * layout.rowHeight) + position.offset
  );
}

export function emojiCell(
  section: Section | undefined,
  index: number,
): EmojiCell | undefined {
  const entry = section?.entries[index];
  if (section && entry) return { section, index, entry };
}

export function emojiFindCell(layout: Layout, group: string, key: string) {
  const section = layout.sections.find(({ id }) => id === group);
  return emojiCell(section, section?.cells.get(key) ?? -1);
}

function cellAtRow(layout: Layout, row: number, column: number) {
  const section = layout.sections.find(
    ({ firstRow, rows }) => row >= firstRow && row < firstRow + rows,
  );
  if (!section) return undefined;
  const index = (row - section.firstRow) * layout.columns;
  return emojiCell(
    section,
    Math.min(index + column, section.entries.length - 1),
  );
}

export function emojiMove(
  layout: Layout,
  cell: EmojiCell,
  key: string,
  viewHeight: number,
) {
  const { columns, rowCount, rowHeight } = layout;
  const row = cell.section.firstRow + Math.floor(cell.index / columns);
  const column = cell.index % columns;
  const clamp = (next: number) => Math.min(rowCount - 1, Math.max(0, next));
  const page = Math.max(1, Math.floor(viewHeight / rowHeight));
  switch (key) {
    case "ArrowUp":
      return cellAtRow(layout, clamp(row - 1), column);
    case "ArrowDown":
      return cellAtRow(layout, clamp(row + 1), column);
    case "PageUp":
      return cellAtRow(layout, clamp(row - page), column);
    case "PageDown":
      return cellAtRow(layout, clamp(row + page), column);
    case "Home":
      return cellAtRow(layout, 0, 0);
    case "End":
      return cellAtRow(layout, rowCount - 1, columns - 1);
    case "ArrowLeft":
      return column > 0
        ? emojiCell(cell.section, cell.index - 1)
        : cellAtRow(layout, clamp(row - 1), row === 0 ? 0 : columns - 1);
    case "ArrowRight":
      return column < columns - 1 &&
        cell.index < cell.section.entries.length - 1
        ? emojiCell(cell.section, cell.index + 1)
        : cellAtRow(layout, clamp(row + 1), row === rowCount - 1 ? column : 0);
    default:
      return undefined;
  }
}

export function emojiWindow(
  layout: Layout,
  section: Section,
  top: number,
  height: number,
  active?: EmojiCell,
) {
  const overscan = 2;
  const first = Math.max(
    0,
    Math.floor((top - section.gridStart) / layout.rowHeight) - overscan,
  );
  const end = Math.min(
    section.rows,
    Math.ceil((top + height - section.gridStart) / layout.rowHeight) + overscan,
  );
  const rows = new Set<number>();
  for (let i = first; i < end; i++) rows.add(i);
  if (active?.section === section)
    rows.add(Math.floor(active.index / layout.columns));
  return [...rows].sort((a, b) => a - b);
}
