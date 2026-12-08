import { Component, type ReactNode, type RefObject } from "react";
import type { RowPlace } from "./channel-list-reading.ts";

const rowSelector = "[data-channel-list-row]";

function firstVisible(
  rows: NodeListOf<HTMLElement>,
  before: (bounds: DOMRect) => boolean,
) {
  let index = 0;
  let end = rows.length;
  while (index < end) {
    const middle = index + Math.floor((end - index) / 2);
    if (before(rows[middle].getBoundingClientRect())) index = middle + 1;
    else end = middle;
  }
  return index;
}

function capture(pane: HTMLElement): RowPlace {
  const rows = pane.querySelectorAll<HTMLElement>(rowSelector);
  const { top, bottom } = pane.getBoundingClientRect();
  const index = firstVisible(rows, (bounds) => bounds.bottom <= top);
  const through = firstVisible(rows, (bounds) => bounds.top < bottom);
  const row = rows[index];
  return {
    offset: row ? row.getBoundingClientRect().top - top : 0,
    ids: Array.from(rows, (entry) => entry.dataset.channelListRow ?? ""),
    visible: Math.max(0, through - index),
    index,
  };
}

function nearestRow(pane: HTMLElement, ids: readonly string[], index: number) {
  const rows = new Map(
    Array.from(pane.querySelectorAll<HTMLElement>(rowSelector), (row) => [
      row.dataset.channelListRow,
      row,
    ]),
  );
  let target = rows.get(ids[index]);
  for (let delta = 1; !target && delta < ids.length; delta++)
    target = rows.get(ids[index + delta]) ?? rows.get(ids[index - delta]);
  return target;
}

function restore(pane: HTMLElement, place: RowPlace) {
  const target = nearestRow(pane, place.ids, place.index);
  if (!target) {
    pane.scrollTop = 0;
    return;
  }
  pane.scrollTop +=
    target.getBoundingClientRect().top -
    pane.getBoundingClientRect().top -
    place.offset;
}

type Props = {
  scroll: RefObject<HTMLElement | null>;
  rows: unknown;
  heading: RefObject<HTMLHeadingElement | null>;
  leadingControl?: boolean;
  query?: string;
  hidden?: boolean;
  focusNeighborAfterRemoval?: boolean;
  replacingRows?: boolean;
  revealFocusedRow?: string;
  start?: RowPlace;
  remember: (place: RowPlace) => void;
  children: ReactNode;
};

type Snapshot = {
  place: RowPlace;
  focused: Element | null;
  focusedId?: string;
};

export class ChannelListPosition extends Component<
  Props,
  object,
  Snapshot | null
> {
  private suspended?: RowPlace;
  private neighborPending = false;

  componentDidMount() {
    const { scroll, start } = this.props;
    if (scroll.current && start) restore(scroll.current, start);
  }

  getSnapshotBeforeUpdate(previous: Props): Snapshot | null {
    const { scroll, rows, hidden, leadingControl } = this.props;
    const pane = scroll.current;
    if (
      !pane ||
      previous.hidden ||
      (previous.rows === rows &&
        hidden === previous.hidden &&
        leadingControl === previous.leadingControl)
    )
      return null;
    const active = document.activeElement;
    const row = active?.closest<HTMLElement>(rowSelector);
    return {
      place: capture(pane),
      focused: row && pane.contains(active) ? active : null,
      focusedId: row?.dataset.channelListRow,
    };
  }

  componentDidUpdate(
    previous: Props,
    _state: unknown,
    snapshot: Snapshot | null,
  ) {
    const {
      hidden,
      scroll,
      query,
      heading,
      focusNeighborAfterRemoval,
      replacingRows,
      revealFocusedRow,
    } = this.props;
    const pane = scroll.current;
    if (!pane) return;
    if (hidden) {
      if (snapshot) this.suspended = snapshot.place;
      return;
    }
    const anchor = snapshot?.place ?? this.suspended;
    if (previous.query !== query) pane.scrollTop = 0;
    else if (anchor) restore(pane, anchor);
    this.suspended = undefined;
    if (this.neighborPending) {
      if (
        document.activeElement !== heading.current ||
        previous.query !== query
      )
        this.neighborPending = false;
      else {
        const row = pane.querySelector<HTMLElement>(rowSelector);
        row?.focus({ preventScroll: true });
        this.neighborPending = !row && Boolean(replacingRows);
      }
    }
    if (
      snapshot?.focused instanceof HTMLElement &&
      document.activeElement === document.body
    ) {
      const { ids } = snapshot.place;
      const index =
        snapshot.focusedId === undefined ? -1 : ids.indexOf(snapshot.focusedId);
      const target = pane.contains(snapshot.focused)
        ? snapshot.focused
        : ((focusNeighborAfterRemoval && index >= 0
            ? nearestRow(pane, ids, index)
            : undefined) ?? heading.current);
      this.neighborPending = Boolean(
        focusNeighborAfterRemoval &&
          replacingRows &&
          target === heading.current,
      );
      target?.focus({ preventScroll: true });
    }
    if (
      revealFocusedRow &&
      snapshot?.focusedId === revealFocusedRow &&
      snapshot.focused instanceof HTMLElement &&
      snapshot.focused === document.activeElement
    ) {
      const { ids, index, visible } = snapshot.place;
      const focusedIndex = ids.indexOf(revealFocusedRow);
      if (focusedIndex < index || focusedIndex >= index + visible) return;
      const bounds = snapshot.focused.getBoundingClientRect();
      const viewport = pane.getBoundingClientRect();
      if (bounds.top < viewport.top)
        pane.scrollTop += bounds.top - viewport.top;
      else if (bounds.bottom > viewport.bottom)
        pane.scrollTop += bounds.bottom - viewport.bottom;
    }
  }

  componentWillUnmount() {
    const pane = this.props.scroll.current;
    if (pane && !this.props.hidden) this.props.remember(capture(pane));
    else if (this.suspended) this.props.remember(this.suspended);
  }

  render() {
    return this.props.children;
  }
}
