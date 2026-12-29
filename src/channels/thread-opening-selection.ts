import type {
  LocalPost,
  LocalThreadWindow,
} from "../mattermost/local-history.ts";
import type {
  readThreadPage,
  ThreadPageRequest,
} from "../mattermost/thread-page.ts";
import { compareReplies } from "./thread-page-policy.ts";

type Cursor = NonNullable<ThreadPageRequest["cursor"]>;
type ReadWindow = () => Promise<LocalThreadWindow>;
type Page = Awaited<ReturnType<typeof readThreadPage>>;

// A timestamp can identify a possible gap. Only a new local projection
// certifies that two intervals are connected.
export function detachedOpeningEdge(window: LocalThreadWindow, last: Cursor) {
  if (
    window.kind !== "ready" ||
    (window.up.kind !== "remote" && window.up.kind !== "time") ||
    (window.up.kind === "remote" && window.down.kind !== "end") ||
    !window.replies.length ||
    compareReplies(last, window.replies[0]) >= 0
  )
    return;
  return window.up;
}

// One instance per forward attempt. Keep the request and its retries in
// the visit that owns them, including while authors and quotes are prepared.
export function pairedOpening(
  last: Cursor,
  start: () => {
    pending: Promise<void> | undefined;
    replies: readonly LocalPost[];
    keepOlder: boolean;
  },
  signal: AbortSignal,
) {
  let projected: readonly LocalPost[] | undefined;
  function project(read: ReadWindow) {
    signal.throwIfAborted();
    projected = start().replies;
    return read();
  }
  return {
    keepsSeparateContext(snapshot: LocalThreadWindow) {
      return start().keepOlder && !!detachedOpeningEdge(snapshot, last);
    },
    async select(read: ReadWindow, before: (cursor: Cursor) => Promise<Page>) {
      let checking = start().pending;
      let snapshot = await project(read);
      checking ??= start().pending;
      while (checking && detachedOpeningEdge(snapshot, last)) {
        await checking;
        snapshot = await project(read);
        const active = start().pending;
        if (active === checking) break;
        checking = active;
      }
      const edge = detachedOpeningEdge(snapshot, last);
      // The time edge already has an owner. Only an explicit cursor can
      // need the additional page that intersection would request next.
      if (edge?.kind !== "remote") return snapshot;
      signal.throwIfAborted();
      const older = await before(edge.cursor);
      signal.throwIfAborted();
      return older.kind === "page" ? project(read) : older;
    },
    refresh(snapshot: LocalThreadWindow, read: ReadWindow) {
      if (start().replies !== projected && detachedOpeningEdge(snapshot, last))
        return project(read);
    },
  };
}
