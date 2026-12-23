import type {
  LocalPost,
  LocalThreadWindow,
} from "../mattermost/local-history.ts";

type Cursor = Pick<LocalPost, "id" | "createAt">;

export function compareReplies(a: Cursor, b: Cursor) {
  return a.createAt - b.createAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

// A fallback requires an exact membership and access check first. Use it
// only if the linked reply still has no window. A refusal always wins.
export function linkedReplyFallback(
  window: LocalThreadWindow,
  link: Cursor | undefined,
  emptyTail: boolean,
) {
  if (!link || window.kind === "unavailable") return;
  if (window.kind === "missing") return { kind: "retry", link } as const;
  if (!emptyTail || window.replies.some((row) => row.id === link.id)) return;

  // A restricted backward scan can return no rows with a newer edge of
  // "end". Only a complete empty window proves there are no replies.
  const last = window.replies.at(-1);
  const endedBeforeLink =
    window.down.kind === "end" &&
    (last ? compareReplies(last, link) < 0 : window.up.kind === "end");
  return {
    kind: "keep",
    link,
    root: window.root,
    verify: !endedBeforeLink,
  } as const;
}

// A signed page excludes its cursor. Keep the permitted linked reply if it
// is a boundary or falls between visible rows. Hidden rows cannot bridge a gap.
export function linkedReplyPlacement(
  window: { up: { cursor?: Cursor }; down: { cursor?: Cursor } },
  rows: readonly Cursor[],
  link: Cursor,
  canShow?: (row: Cursor) => boolean,
) {
  if (rows.some((row) => row.id === link.id)) return "present";
  if (window.up.cursor?.id === link.id || window.down.cursor?.id === link.id)
    return "retain";
  const visible = canShow ? rows.filter(canShow) : rows;
  return visible.length > 0 &&
    compareReplies(visible[0], link) < 0 &&
    compareReplies(visible[visible.length - 1], link) > 0
    ? "retain"
    : "disjoint";
}
