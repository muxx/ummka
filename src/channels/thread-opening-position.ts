import type { ThreadReadingPlace } from "./thread-inbox.ts";

type Opening = {
  focusedId?: string;
  newOpeningUnread: boolean;
  firstUnread?: string;
  openingPreview?: { postId?: string };
  placeOpeningAtEnd: boolean;
};

type Placement = {
  active: boolean;
  arrival: boolean;
  retained: boolean;
  placedUnread: boolean;
  keptId?: string;
};

// Decide before restoring the old scroll offset. In particular a freshly
// confirmed marker must not first scroll to the old end. Manual input retires
// automatic placement until a new explicit navigation starts.
export function threadOpeningPosition(
  opening: Opening,
  { active, arrival, retained, placedUnread, keptId }: Placement,
) {
  if (opening.focusedId) return arrival ? "link" : "restore";
  if (!active || (retained && !opening.newOpeningUnread)) return "restore";
  if (opening.firstUnread && !placedUnread)
    return keptId === opening.firstUnread ? "keepUnread" : "unread";
  if (retained) return "restore";
  if (opening.openingPreview) return "preview";
  return !placedUnread && opening.placeOpeningAtEnd ? "end" : "restore";
}

export type ThreadOpeningProps = Opening & {
  arrivalRequest?: number | { id: string };
  retainedPlace?: ThreadReadingPlace;
  waitingForMark: boolean;
  openingAtUnread: boolean;
};

function awaitingUnread(props: ThreadOpeningProps) {
  return props.waitingForMark || props.openingAtUnread;
}

// A mounted feed may receive several explicit links, even to the same
// reply. Each request can start placement again, but it never erases a
// reader gesture or a confirmed unread position from this visit.
export class ThreadOpening {
  private automatic = true;
  private moved = false;
  private placedUnread = false;
  private lastArrival?: ThreadOpeningProps["arrivalRequest"];

  get active() {
    return this.automatic;
  }

  get userNavigated() {
    return this.moved;
  }

  get hasUnreadOrManualAnchor() {
    return this.placedUnread || this.moved;
  }

  stop() {
    this.automatic = false;
  }

  readerMoved() {
    this.moved = true;
    this.stop();
  }

  pendingArrival(request: ThreadOpeningProps["arrivalRequest"]) {
    return request !== undefined && this.lastArrival !== request;
  }

  pendingUnread(props: ThreadOpeningProps) {
    return (
      this.automatic &&
      !this.placedUnread &&
      (!props.retainedPlace || props.newOpeningUnread) &&
      awaitingUnread(props)
    );
  }

  next(props: ThreadOpeningProps, mount: boolean, keptId?: string) {
    const retained = !!props.retainedPlace;
    const action = threadOpeningPosition(props, {
      active: this.automatic,
      arrival: mount ? !retained : this.pendingArrival(props.arrivalRequest),
      retained,
      placedUnread: this.placedUnread,
      keptId,
    });
    if (action === "link") this.automatic = true;
    if (action === "end") this.automatic = awaitingUnread(props);
    return action;
  }

  // Choosing a target does not mean its row or marker is mounted yet.
  linkPlaced(request: ThreadOpeningProps["arrivalRequest"]) {
    this.lastArrival = request;
  }

  unreadPlaced() {
    this.placedUnread = true;
  }
}
