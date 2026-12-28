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
