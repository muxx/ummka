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
  const { reader, feed } = session;
  feed?.current?.beginLink();
  return {
    teamName,
    rootId,
    channelId,
    async open(request, post) {
      const id = request.target.postId;
      if (!id) return false;
      const { signal } = request;
      const current = reader.getSnapshot();
      if (signal.aborted || active.current !== session || current.unavailable) {
        request.dismiss();
        return true;
      }
      const root = id === current.root?.id ? current.root : undefined;
      if (root ? !feed?.current?.hasRoot() : !reader.hasPost(id)) {
        const loaded = await reader.jumpToPost(
          root ?? post ?? { id, localOnly: true },
          signal,
          feed?.current?.holdLinkEnd,
        );
        if (signal.aborted || active.current !== session) {
          request.dismiss();
          return true;
        }
        // An unknown ID may belong to a different conversation. Let the
        // normal destination and membership checks decide where to go.
        if (loaded === "missing") return false;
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
          if (active.current !== session) request.dismiss();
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
        if (active.current === session) feed?.current?.cancelLinkPosition();
      }
      signal.addEventListener("abort", cancel, { once: true });
      return true;
    },
  };
}
