import {
  Component,
  type ReactNode,
  type RefObject,
  useEffect,
  useRef,
} from "react";
import { atListStart, firstVisibleRowIndex } from "./list-viewport.ts";

type Rows = readonly { id: string }[];
type Props = {
  scroll: RefObject<HTMLDivElement | null>;
  visible: boolean;
  query: string;
  rows: Rows;
  layout: readonly unknown[];
  children: ReactNode;
};
type Position = {
  scrollTop: number;
  anchor?: { rows: Rows; index: number; offset: number };
};
type Snapshot = {
  place: Position;
  hadFocus: boolean;
  retry: Element | null;
};
export type DirectoryVisit = {
  available: boolean;
  filter: string;
  top: number;
  anchor?: { id: string; offset: number };
};

export function captureDirectoryVisit(
  host: HTMLElement | null,
): DirectoryVisit | undefined {
  const pane = host?.querySelector<HTMLElement>(
    ".directory-scroll:not([hidden])",
  );
  if (!pane) return;
  const first = firstRow(pane);
  const id = first?.row.dataset.directoryId;
  return {
    available: pane.hasAttribute("data-available"),
    filter:
      pane.querySelector<HTMLInputElement>(".directory-filter")?.value ?? "",
    top: pane.scrollTop,
    anchor:
      first && id && !atListStart(pane.scrollTop)
        ? { id, offset: first.row.getBoundingClientRect().top - first.top }
        : undefined,
  };
}

// A new team workspace mounts the scroll container before its rows arrive.
export function useDirectoryStart(
  scroll: RefObject<HTMLDivElement | null>,
  initial: DirectoryVisit | undefined,
  visible: boolean,
  rows: Rows,
) {
  const pending = useRef(initial);
  useEffect(() => {
    const pane = scroll.current;
    const place = pending.current;
    if (!pane || !visible || !place || !rows.length) return;
    pending.current = undefined;
    const point = place.anchor;
    const row = point && directoryRow(pane, point.id);
    pane.scrollTop = place.top;
    if (row && point)
      pane.scrollTop +=
        row.getBoundingClientRect().top -
        pane.getBoundingClientRect().top -
        point.offset;
  }, [scroll, visible, rows]);
}

export function directoryRow(pane: HTMLElement, id: string) {
  return pane.querySelector<HTMLElement>(
    `[data-directory-id="${CSS.escape(id)}"]`,
  );
}

function firstRow(pane: HTMLElement) {
  const rows = pane.querySelector("[data-directory-rows]")?.children;
  if (!rows?.length) return null;
  const top = pane.getBoundingClientRect().top;
  const index = firstVisibleRowIndex(rows, top);
  const row = rows[index]?.firstElementChild;
  return row instanceof HTMLElement ? { row, index, top } : null;
}

export function firstNewDirectoryRow(
  pane: HTMLElement,
  before: Rows,
  rows: Rows,
) {
  const known = new Set(before.map((row) => row.id));
  const added = rows.find((row) => !known.has(row.id));
  return added && directoryRow(pane, added.id);
}

export function directoryFocusFallback(pane: HTMLElement) {
  const first = firstRow(pane);
  return (
    first?.row ?? pane.querySelector<HTMLElement>(".panel-state h3[tabindex]")
  );
}

function capture(pane: HTMLElement, rows: Rows): Position {
  const scrollTop = pane.scrollTop;
  const first = !atListStart(scrollTop) && firstRow(pane);
  if (!first) return { scrollTop };
  const { row, index, top } = first;
  return {
    scrollTop,
    anchor: { rows, index, offset: row.getBoundingClientRect().top - top },
  };
}

function survivingRow(
  pane: HTMLElement,
  anchor: NonNullable<Position["anchor"]>,
  rows: Rows,
) {
  const original = anchor.rows[anchor.index];
  if (!original) return null;
  const row = directoryRow(pane, original.id);
  if (row || rows === anchor.rows) return row;
  const current = new Set(rows.map(({ id }) => id));
  for (let index = anchor.index + 1; index < anchor.rows.length; index++) {
    const { id } = anchor.rows[index];
    if (current.has(id)) return directoryRow(pane, id);
  }
  for (let index = anchor.index - 1; index >= 0; index--) {
    const { id } = anchor.rows[index];
    if (current.has(id)) return directoryRow(pane, id);
  }
  return null;
}

function restore(pane: HTMLElement, place: Position, rows: Rows) {
  pane.scrollTop = place.scrollTop;
  if (!place.anchor) return;
  const row = survivingRow(pane, place.anchor, rows);
  if (row)
    pane.scrollTop +=
      row.getBoundingClientRect().top -
      pane.getBoundingClientRect().top -
      place.anchor.offset;
  else pane.scrollTop = 0;
}

// Read the old layout only before a change to the rendered list or its visibility.
export class DirectoryPosition extends Component<Props> {
  private departure: Position | null = null;
  private unfiltered: Position | null = null;

  getSnapshotBeforeUpdate(previous: Props): Snapshot | null {
    const { rows, query, layout, visible, scroll } = this.props;
    const pane = scroll.current;
    if (
      !previous.visible ||
      !pane ||
      (visible &&
        query === previous.query &&
        rows === previous.rows &&
        layout.every((value, index) =>
          Object.is(value, previous.layout[index]),
        ))
    )
      return null;
    return {
      place: capture(pane, previous.rows),
      hadFocus: pane.contains(document.activeElement),
      retry: document.activeElement?.hasAttribute("data-directory-retry")
        ? document.activeElement
        : null,
    };
  }

  componentDidUpdate(
    previous: Props,
    _state: unknown,
    current: Snapshot | null,
  ) {
    const { rows, query, visible, scroll } = this.props;
    const pane = scroll.current;
    if (!pane) return;
    if (!visible) {
      if (current) this.departure = current.place;
      return;
    }
    if (previous.query !== query) {
      if (!previous.query) this.unfiltered = current?.place ?? null;
      if (!query) {
        if (this.unfiltered) restore(pane, this.unfiltered, rows);
        this.unfiltered = null;
      } else pane.scrollTop = 0;
      return;
    }
    const place = current?.place ?? this.departure;
    if (!place) return;
    this.departure = null;
    restore(pane, place, rows);
    if (!current?.hadFocus) return;
    const active = document.activeElement;
    // A successful retry can either remove the control or turn it back
    // into Load more. Respect focus moved elsewhere during the request.
    if (
      current.retry &&
      (active === document.body ||
        (active === current.retry &&
          !active.hasAttribute("data-directory-retry")))
    ) {
      const added = firstNewDirectoryRow(pane, previous.rows, rows);
      if (added) {
        added.focus();
        return;
      }
    }
    if (active === document.body)
      directoryFocusFallback(pane)?.focus({ preventScroll: true });
  }

  render() {
    return this.props.children;
  }
}
