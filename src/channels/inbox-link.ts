import type { RefObject } from "react";
import { flushSync } from "react-dom";
import { observeLinkDestination } from "./observe-link-destination.ts";
import { showPostArrival } from "./post-arrival.ts";
import type {
  InboxLink,
  PublishedReadingOrigin,
} from "./published-reading-history.ts";
import type { OpenThreadSession } from "./ThreadPane.tsx";
import { focusedPostPosition } from "./timeline-link-position.ts";

// The proposal belongs to this visit only. The history stack retains just
// the serializable origin, never the reader or the link element.
export function captureInboxLink(
  active: RefObject<OpenThreadSession | null>,
  origin: PublishedReadingOrigin,
  teamName: string,
  anchor: HTMLAnchorElement,
): InboxLink | undefined {
  const session = active.current;
  const panes = anchor.closest<HTMLElement>(".channels-panes");
  const show = session?.showLink;
  const { rootId, channelId } = origin;
  if (
    !session ||
    !show ||
    !panes ||
    !rootId ||
    session.reader.rootId !== rootId ||
    session.reader.channelId !== channelId
  )
    return;
  // A signed save can replace the reader without changing the open pane.
  // Its feed ref belongs to the visit, even if the same thread is reopened later.
  function sameVisit(next: OpenThreadSession | null) {
    return (
      next === session ||
      Boolean(
        next &&
          session?.feed &&
          next.feed === session.feed &&
          next.reader.rootId === rootId &&
          next.reader.channelId === channelId,
      )
    );
  }
  session.feed?.current?.beginLink();
  return {
    teamName,
    rootId,
    channelId,
    async open(request, post) {
      const id = request.target.postId;
      if (!id) return false;
      const { signal } = request;
      const visit = active.current;
      const owner = visit && sameVisit(visit) ? visit : session;
      const { reader, feed } = owner;
      const current = reader.getSnapshot();
      // A refused reader cannot show even a newly verified reply. Allow
      // normal routing to open it without reviving the refused window.
      const canRoute = () =>
        !signal.aborted &&
        (sameVisit(active.current) ||
          (!active.current && reader.getSnapshot().unavailable));
      if (
        current.unavailable &&
        current.unavailable !== "session" &&
        current.unavailable !== "unauthorized" &&
        canRoute()
      )
        return false;
      if (signal.aborted || active.current !== owner || current.unavailable) {
        request.dismiss();
        return true;
      }
      const root = id === current.root?.id ? current.root : undefined;
      if (root ? !feed?.current?.hasRoot() : !reader.hasPost(id)) {
        const loaded = await reader.jumpToPost(
          root ?? post ?? { id, lookup: "link" },
          signal,
          feed?.current?.holdLinkEnd,
        );
        // A refusal of the source may have detached this reader. The
        // destination still needs its own signed check unless we left.
        if (loaded === "missing" && canRoute()) return false;
        if (signal.aborted || active.current !== owner) {
          request.dismiss();
          return true;
        }
        if (loaded !== true) {
          request.stop(loaded === "unavailable" ? "unavailable" : "failed");
          return true;
        }
      }
      if (id === origin.postId) {
        const row = anchor.closest<HTMLElement>("[data-post-id]");
        if (row) showPostArrival(row);
        request.dismiss();
        return true;
      }
      // Commit the focus before scheduling the visibility check. The feed
      // measures folded cards and centers the post in that same frame.
      flushSync(() => show(id));
      // A focused row can still be outside the viewport or in a covered window.
      const stop = observeLinkDestination(
        panes,
        panes,
        signal,
        () => {},
        () => {
          if (active.current !== owner) request.dismiss();
          else if (!reader.hasPost(id)) {
            request.stop("unavailable");
            if (
              focusedPostPosition(panes, origin.postId, true, anchor) ===
              "visible"
            )
              anchor.focus({ preventScroll: true });
          } else if (focusedPostPosition(panes, id, true) === "visible") {
            signal.removeEventListener("abort", cancel);
            stop();
            request.shown(id);
          } else request.showPendingActions();
        },
      );
      function cancel() {
        stop();
        if (active.current === owner) feed?.current?.cancelLinkPosition();
      }
      signal.addEventListener("abort", cancel, { once: true });
      return true;
    },
  };
}
