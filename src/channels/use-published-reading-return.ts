import {
  type RefObject,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
} from "react";
import type { MessageNavigation } from "../entry/use-message-navigation.tsx";
import type { LocalPost } from "../mattermost/local-history.ts";
import {
  type PublishedLinkLanding,
  type PublishedReadingOrigin,
  publishedOriginLink,
} from "./published-reading-history.ts";
import { restoreReadingLink } from "./restore-reading-link.ts";
import { verifyChannelLink } from "./saved-link-return.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";

type Position = NonNullable<MessageNavigation["position"]>;

export function usePublishedReadingReturn({
  connection,
  online,
  chosen,
  collapsed,
  surfaceReady,
  savedLatest,
  onVerified,
  onVerificationFailure,
  host,
  focusRequest,
  linkPlacement,
  readingReady,
  readingReturn,
  onRestore,
}: {
  connection: WorkspaceConnection;
  online: boolean;
  chosen: string | null;
  collapsed?: boolean;
  surfaceReady: boolean;
  savedLatest: boolean;
  onVerified: (requestId: number) => void;
  onVerificationFailure: (
    post: LocalPost,
    issue: "unavailable" | "left" | "session" | "unauthorized",
  ) => void;
  host: RefObject<HTMLElement | null>;
  focusRequest?: Extract<Position["request"], { kind: "focus" }>;
  linkPlacement: Position["readingReturn"];
  readingReady: boolean;
  readingReturn: MessageNavigation["readingReturn"];
  onRestore: (collection: PublishedReadingOrigin["collection"]) => void;
}) {
  const verifiedReturn = useEffectEvent(
    (
      requestId: number,
      post: LocalPost,
      issue: "verified" | "unavailable" | "left" | "session" | "unauthorized",
    ) => {
      if (focusRequest?.requestId !== requestId || chosen !== post.channelId)
        return;
      if (issue === "verified") return onVerified(requestId);
      onVerificationFailure(post, issue);
      if (issue === "unavailable" || issue === "left")
        readingReturn?.landed(requestId, "unavailable");
    },
  );
  // Verify the visible channel even when the reply is refused or dismissed.
  // Only link focus needs a mounted pane.
  const savedFocus =
    linkPlacement?.fromHistory &&
    (!linkPlacement.origin.inbox || focusRequest?.post.rootId) &&
    (surfaceReady || savedLatest)
      ? focusRequest
      : undefined;
  const savedPost = savedFocus?.post;
  const savedTeam = savedFocus?.teamId;
  const savedId = savedFocus?.requestId;
  useEffect(() => {
    if (
      !savedPost ||
      !savedTeam ||
      savedId === undefined ||
      !online ||
      collapsed === undefined ||
      chosen !== savedPost.channelId
    )
      return;
    const controller = new AbortController();
    void verifyChannelLink(
      connection,
      savedTeam,
      savedPost,
      collapsed,
      controller.signal,
      savedLatest,
    ).then((issue) => {
      if (!controller.signal.aborted && issue)
        verifiedReturn(savedId, savedPost, issue);
    });
    return () => controller.abort();
  }, [
    savedId,
    savedPost,
    savedTeam,
    online,
    collapsed,
    chosen,
    connection,
    savedLatest,
  ]);
  const restoredControl = useRef<Element | null>(null);
  const landedReading = useRef<number | undefined>(undefined);
  const reportReadingLanding = useEffectEvent(
    (id: number, notice?: PublishedLinkLanding) =>
      readingReturn?.landed(id, notice),
  );
  // Releasing the prepared window changes the request object, not the landing.
  const landingId = focusRequest?.requestId;
  useLayoutEffect(() => {
    if (
      !linkPlacement ||
      landingId === undefined ||
      !readingReady ||
      landedReading.current === landingId
    )
      return;
    const release = restoreReadingLink(host, linkPlacement.origin, (notice) => {
      landedReading.current = landingId;
      restoredControl.current = notice ? null : document.activeElement;
      reportReadingLanding(landingId, notice);
    });
    return () => {
      restoredControl.current = null;
      release();
    };
  }, [host, landingId, linkPlacement, readingReady]);
  const restoredReadingCollection = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    if (
      !linkPlacement ||
      !focusRequest ||
      restoredReadingCollection.current === focusRequest.requestId
    )
      return;
    restoredReadingCollection.current = focusRequest.requestId;
    onRestore(linkPlacement.origin.collection);
  });
  const lastReadingNotice = useRef(readingReturn?.notice);
  useLayoutEffect(() => {
    const notice = readingReturn?.notice;
    if (lastReadingNotice.current === notice) return;
    lastReadingNotice.current = notice;
    if (
      notice !== "offline" &&
      notice !== "failed" &&
      notice !== "noPrevious" &&
      notice !== "unavailable"
    )
      return;
    const root = host.current;
    (
      (notice === "offline" || notice === "failed"
        ? root?.querySelector<HTMLElement>(".global-back:not(:disabled)")
        : null) ?? root?.querySelector<HTMLElement>(".published-reading-status")
    )?.focus({ preventScroll: true });
  }, [host, readingReturn?.notice]);

  // The timeline captured the focused control immediately before replacing the row.
  return (pane: HTMLElement, control: HTMLElement) => {
    if (
      !linkPlacement?.fromHistory ||
      !readingReady ||
      landingId === undefined ||
      landedReading.current !== landingId ||
      restoredControl.current !== control
    )
      return false;
    const { origin } = linkPlacement;
    const row = pane.querySelector<HTMLElement>(
      `article[data-post-id="${CSS.escape(origin.postId)}"]`,
    );
    if (!row || row.closest("[inert], [hidden]")) return false;
    const destination = publishedOriginLink(row, origin.link);
    if ("link" in destination) {
      if (destination.link === control) return false;
      restoredControl.current = destination.link;
      destination.link.focus({ preventScroll: true });
    } else {
      restoredControl.current = null;
      row.tabIndex = -1;
      row.focus({ preventScroll: true });
      readingReturn?.landed(landingId, destination.notice);
    }
    return true;
  };
}
