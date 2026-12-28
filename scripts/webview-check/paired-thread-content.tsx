import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { ThreadContent } from "../../src/channels/ThreadPane.tsx";
import { openThreadReplyWindow } from "../../src/channels/thread-reply-window.ts";
import type { WorkspaceConnection } from "../../src/channels/use-workspace-read.ts";
import type { LocalPost } from "../../src/mattermost/local-history.ts";
import "../../src/channels/timeline.css";

const userId = "f".repeat(26);
const channelId = "d".repeat(26);
const start = new Date(2020, 0, 1, 12).getTime();
const parent: LocalPost = {
  id: "p".repeat(26),
  channelId,
  userId: "w".repeat(26),
  rootId: null,
  createAt: start,
  updateAt: start,
  editAt: 0,
  isPinned: false,
  type: "",
  hashtags: "",
  message: "Discussion",
  messageSource: null,
  fromWebhook: false,
  displayPriority: "standard",
  aiAttribution: { kind: "none" },
  reactions: [],
};
const noop = () => {};
function gate() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { wait, release };
}

// WebKitGTK has no signed HTTP test runner. Replay the two publications
// using the real panel, including day groups, loaders and receipt divider.
export async function checkPairedContent(width: number) {
  if (window.innerWidth !== width)
    throw Error("Wrong thread viewport " + [window.innerWidth, width]);
  for (const count of [3, 14]) {
    for (const overnight of [false, true]) {
      const up = await renderPair(count, "up", overnight);
      const down = await renderPair(count, "down", overnight);
      if (Math.abs(up - down) > 1)
        throw Error(
          "Page order changed reply position " + [width, count, up, down],
        );
    }
  }
}

async function renderPair(
  count: number,
  first: "up" | "down",
  overnight: boolean,
) {
  function stamp(i: number) {
    return start + 100 + i + (overnight && i >= count ? 86400000 : 0);
  }
  const replies = Array.from({ length: count === 3 ? 5 : 15 }, (_, i) => ({
    ...parent,
    rootId: parent.id,
    id: String(i + 1).padStart(26, "0"),
    createAt: stamp(i),
    updateAt: stamp(i),
    message: "Saved reply " + (i + 1),
  }));
  const boundary = { userId, lastViewedAt: replies[count - 1].createAt };
  const scope = { channelId, rootId: parent.id, collapsedThreads: true };
  const gateUp = gate(),
    gateDown = gate();
  const controller = new AbortController();
  const methods = {
    lifetime: controller.signal,
    readSavedProfiles: async () => ({ profiles: {}, usernames: {} }),
    prepareOpeningPosts: async (posts) => posts,
    subscribeToChannelHistory: () => noop,
    subscribeToPostActivity: () => noop,
    readPendingPosts: async () => [],
    retireDeliveredPosts: async () => 0,
    getSavedPostPresentation: () => "unsaved",
    subscribeToSavedPostState: () => noop,
  } satisfies Partial<WorkspaceConnection>;
  const account: Partial<WorkspaceConnection> = methods;
  const saved = replies.slice(0, count);
  const completed: string[] = [];
  const reader = openThreadReplyWindow(
    {
      ...methods,
      async readThreadPage({ direction }) {
        await (direction === "up" ? gateUp : gateDown).wait;
        completed.push(direction);
        return {
          kind: "page",
          root: {
            ...parent,
            rootId: "",
            deleteAt: 0,
            props: {},
            originalId: "",
            messageSource: undefined,
          },
          replies: (direction === "up"
            ? [...saved].reverse()
            : replies.slice(count)
          ).map((row) => ({
            ...row,
            deleteAt: 0,
            props: {},
            originalId: "",
            messageSource: undefined,
          })),
          next: null,
        };
      },
    },
    scope,
    boundary,
    parent,
    {
      root: parent,
      replies: saved,
      up: { status: "end" },
      down: { status: "end" },
      savedAuthorsPrepared: true,
    },
  );
  const host = document.createElement("section");
  host.style.cssText =
    "position:fixed;left:0;top:0;width:100%;height:340px;z-index:11";
  document.body.append(host);
  const root = createRoot(host);
  const loader = ".reading-pane-loading, .page-edge__progress";
  const check = () => {
    const feed = host.querySelector<HTMLElement>(".thread-feed");
    if (!feed || host.querySelector(loader)) throw Error("Lost saved feed");
    const rows = feed.querySelectorAll<HTMLElement>(
      ".thread-reply article[data-post-id]",
    );
    if (rows.length !== count && rows.length !== replies.length)
      throw Error("Missing context " + rows.length);
    rows.forEach((row, i) => {
      if (row.dataset.postId !== replies[i].id) throw Error("Unexpected row");
    });
    if (
      feed.querySelector(".thread-count")?.textContent !==
      rows.length + " replies"
    )
      throw Error("Missing total " + [count, first, rows.length]);
    const days = feed.querySelectorAll(".timeline-day");
    const split = overnight && rows.length > count;
    if (
      days.length !== (split ? 2 : 1) ||
      days[0]?.textContent !== "Wednesday, January 1" ||
      (split && days[1]?.textContent !== "Thursday, January 2")
    )
      throw Error("Unexpected days " + Array.from(days, (d) => d.textContent));
    const marker = feed.querySelector("[data-live-unread]");
    rows.forEach((row, i) => {
      const day = days[split && i >= count ? 1 : 0];
      if (
        !day.parentElement?.contains(row) ||
        !(day.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING)
      )
        throw Error("Wrong date group " + i);
    });
    if (!marker) return;
    const target = rows[count];
    if (!target || marker.nextElementSibling !== target)
      throw Error("Wrong target");
    const box = feed.getBoundingClientRect();
    const divider = marker.getBoundingClientRect();
    if (
      getComputedStyle(marker).visibility !== "visible" ||
      !divider.width ||
      !divider.height ||
      divider.top < box.top ||
      divider.bottom > box.bottom
    )
      throw Error("Hidden unread divider");
    const top = target.getBoundingClientRect().top - box.top;
    if (top < 0 || top >= box.height)
      throw Error("Unread outside " + top + "/" + box.height);
    return top;
  };
  let opening: Promise<unknown> | undefined;
  const original = reader.open;
  reader.open = (...args) => (opening = original(...args));
  let failure: unknown;
  let confirmed: number | undefined;
  const capture = () => {
    try {
      const top = check();
      if (
        confirmed !== undefined &&
        (top === undefined || Math.abs(top - confirmed) > 1)
      )
        throw Error("Lost unread position " + [count, first, confirmed, top]);
      if (top !== undefined) confirmed ??= top;
    } catch (error) {
      failure ??= error;
    }
  };
  const observer = new MutationObserver((changes) => {
    for (const change of changes)
      for (const node of change.addedNodes)
        if (
          node instanceof Element &&
          (node.matches(loader) || node.querySelector(loader))
        )
          failure ??= Error("Transient history loader");
    capture();
  });
  try {
    flushSync(() =>
      root.render(
        <ThreadContent
          reader={reader}
          connection={account as WorkspaceConnection}
          userId={userId}
          post={parent}
          collapsedThreads
          teamId={"t".repeat(26)}
          controlsHost={null}
          locale="en"
          online
          author={() => ({ name: "Reader" })}
          nameFormat="username"
          sessionIssue={noop}
          eventReader={{ current: null }}
          renderComposer={() => null}
          checkingOpeningMark={false}
          waitingForMark={false}
          newOpeningUnread
          openingBoundary={boundary.lastViewedAt}
          lastViewedAt={boundary.lastViewedAt}
          feedRef={{ current: null }}
          focusRef={{ current: undefined }}
          composerRef={{ current: null }}
        />,
      ),
    );
    observer.observe(host, { childList: true, subtree: true });
    capture();
    if (!opening) throw Error("No opening");
    // React updates from the external store commit before the next task.
    // A covered test window may suspend requestAnimationFrame indefinitely.
    const settle = () =>
      new Promise<void>((resolve) => {
        // A background WebView can also throttle zero-delay timers.
        const { port1, port2 } = new MessageChannel();
        port1.onmessage = () => {
          port1.close();
          port2.close();
          resolve();
        };
        port2.postMessage(null);
      });
    (first === "up" ? gateUp : gateDown).release();
    await settle();
    capture();
    if (completed.length !== 1 || completed[0] !== first)
      throw Error("Wrong first page " + completed);
    if (failure) throw failure;
    if (
      reader.getSnapshot()[first].status !== "end" ||
      (confirmed !== undefined) !== (first === "down")
    )
      throw Error("Missing first publication " + [first, count, confirmed]);
    if (count === 14 && !overnight) {
      // Hold the opposite edge past the one-second history caption delay.
      await new Promise<void>((resolve) => setTimeout(resolve, 1100));
      capture();
      if (failure) throw failure;
    }
    gateUp.release();
    gateDown.release();
    await opening;
    await settle();
    capture();
    if (failure) throw failure;
    const { up, down } = reader.getSnapshot();
    if (
      up.status !== "end" ||
      down.status !== "end" ||
      confirmed === undefined ||
      completed.join() !== (first === "up" ? "up,down" : "down,up") ||
      !reader.hasCheckedOpening()
    )
      throw Error("Missing paired content " + [confirmed, completed]);
    return confirmed;
  } finally {
    gateUp.release();
    gateDown.release();
    observer.disconnect();
    root.unmount();
    host.remove();
    reader.close();
    controller.abort();
  }
}
