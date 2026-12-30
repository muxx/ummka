import { waitFor } from "@testing-library/dom";
import { type ReactNode, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { ChannelsFrame } from "../../src/channels/ChannelsFrame.tsx";
import {
  HistoryPageEdge,
  historyPageError,
} from "../../src/channels/HistoryPageEdge.tsx";
import {
  readSavedThread,
  savedThreadSeed,
  threadHistoryAccount,
} from "../../src/channels/read-saved-thread.ts";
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

type Position = [left: number, top: number];

function moved([x, y]: Position, [left, top]: Position) {
  return Math.abs(x - left) > 1 || Math.abs(y - top) > 1;
}

// WebKitGTK has no signed HTTP test runner. Replay the two publications
// using the real panel, including day groups, loaders and receipt divider.
function checkGapCaption() {
  const host = document.createElement("section");
  host.className = "timeline-scroll thread-feed";
  host.style.cssText = "position:fixed;inset:0;height:200px";
  document.body.append(host);
  const root = createRoot(host);
  try {
    flushSync(() =>
      root.render(
        <div className="timeline-day-group">
          <HistoryPageEdge
            direction="up"
            locale="en"
            failed
            description={historyPageError(
              "en",
              "Couldn’t load the replies between these messages",
              "server",
            )}
            action={{ label: "Load replies", run: noop }}
          />
        </div>,
      ),
    );
    const caption = host.querySelector(".page-edge__caption");
    const retry = host.querySelector("button");
    if (!caption || !retry) throw Error("Missing gap caption or retry");
    const bounds = host.getBoundingClientRect();
    const text = document.createRange();
    text.selectNodeContents(caption);
    const lines = Array.from(text.getClientRects());
    if (
      !lines.length ||
      [...lines, retry.getBoundingClientRect()].some(
        (box) =>
          !box.width ||
          box.left < bounds.left - 1 ||
          box.right > bounds.right + 1,
      )
    )
      throw Error("Clipped gap caption or retry at width " + bounds.width);
  } finally {
    root.unmount();
    host.remove();
  }
}

export async function checkPairedContent(width: number) {
  if (window.innerWidth !== width)
    throw Error("Wrong thread viewport " + [window.innerWidth, width]);
  checkGapCaption();
  const openings: Opening[] = [{ kind: "notification" }];
  for (const count of [3, 14] as const)
    for (const overnight of [false, true])
      openings.push({ kind: "unread", count, overnight });
  for (const scenario of openings) {
    const up = await renderPair(scenario, "up");
    const down = await renderPair(scenario, "down");
    if (moved(up, down))
      throw Error(
        "Page order changed reply position " +
          [width, JSON.stringify(scenario), up, down],
      );
  }
  await renderPair({ kind: "lateScroll" }, "down");
}

type Opening =
  | { kind: "notification" | "lateScroll" }
  | { kind: "unread"; count: 3 | 14; overnight: boolean };

// Scroll corrections can move a row and undo the shift without any DOM
// mutation. Keep sampling across tasks, including the slow-page case.
function watchFrames(
  host: HTMLElement,
  capture: (source: "frame" | "scroll") => void,
) {
  // A later animation callback can move the feed after our last sample.
  // Read that offset in capture phase, before ThreadFeed restores its anchor.
  const scroll = () => capture("scroll");
  host.addEventListener("scroll", scroll, true);
  let sampled = 0;
  let ready: (() => void) | undefined;
  function sample() {
    frame = requestAnimationFrame(sample);
    capture("frame");
    // Resolve at the start of the next frame, after both full frames
    // and the scroll events queued by the second frame's later callbacks.
    if (++sampled === 3) ready?.();
  }
  let frame = requestAnimationFrame(sample);
  return {
    // Let the browser paint between measurements before releasing another
    // page. A suspended WebView must not silently pass a frame check.
    nextPair: () =>
      new Promise<void>((resolve, reject) => {
        sampled = 0;
        const timer = setTimeout(
          () =>
            reject(
              Error(
                "No thread frames: " +
                  [window.innerWidth, document.visibilityState, sampled],
              ),
            ),
          5000,
        );
        ready = () => {
          clearTimeout(timer);
          ready = undefined;
          resolve();
        };
      }),
    stop() {
      cancelAnimationFrame(frame);
      host.removeEventListener("scroll", scroll, true);
    },
  };
}

async function checkLateScroll(host: HTMLElement, stage: "gap" | "final") {
  const feed = host.querySelector<HTMLElement>(".thread-feed");
  const row = document.activeElement;
  if (!feed || !row || !feed.contains(row))
    throw Error("Missing focused reply");
  const top = () => row.getBoundingClientRect().top;
  const initial = row.getBoundingClientRect();
  let shifted = false;
  const frames = watchFrames(host, () => {
    if (Math.abs(top() - initial.top - 16) <= 1) shifted = true;
  });
  // While the gap is open the production scroll handler restores the row.
  // Once both pages arrive, move after sample two and undo it a frame later.
  let change = requestAnimationFrame(() => {
    if (stage === "gap") feed.scrollTop -= 16;
    else
      change = requestAnimationFrame(() => {
        const offset = feed.scrollTop;
        feed.scrollTop -= 16;
        change = requestAnimationFrame(() => {
          feed.scrollTop = offset;
        });
      });
  });
  try {
    await frames.nextPair();
    if (!shifted) throw Error("Missed late scroll at " + stage);
    if (stage === "final") await frames.nextPair();
    if (Math.abs(top() - initial.top) > 1)
      throw Error(
        "Failed to restore after late scroll " + [stage, initial.top, top()],
      );
    return [initial.left, initial.top] satisfies Position;
  } finally {
    cancelAnimationFrame(change);
    frames.stop();
  }
}

type NativeAccount = Pick<
  WorkspaceConnection,
  | "readThreadPage"
  | "readThreadWindow"
  | "readPostAnchor"
  | "readPostDestination"
  | "prepareOpeningPosts"
>;

export async function checkSavedNotification(
  account: NativeAccount,
  teamId: string,
  release: () => Promise<void>,
) {
  const positions: Position[] = [];
  for (const first of ["up", "down"] as const) {
    const prefix = first === "up" ? "visitm" : "visitn";
    const scope = {
      channelId,
      rootId: prefix.padEnd(26, "0"),
      collapsedThreads: true,
    };
    const address = { ...scope, teamId };
    // Save the previous end, then receive just the new body as on a notification.
    await account.readThreadPage({ ...scope, direction: "up" });
    const { post } = await account.readPostAnchor(
      prefix + "61".padStart(20, "0"),
      undefined,
      channelId,
    );
    if (!post || post.rootId !== scope.rootId)
      throw Error("Missing isolated notification");
    const { readContext } = await readSavedThread(
      account,
      address,
      undefined,
      post,
      undefined,
      new AbortController().signal,
    );
    const previous = await readContext?.();
    if (previous?.kind !== "ready" || previous.replies.length !== 60)
      throw Error("Missing previous end");
    const position = await renderPair({ kind: "notification" }, first, {
      account,
      teamId,
      release,
      target: post,
      context: savedThreadSeed(account, address, previous),
    });
    positions.push(position);
  }
  if (moved(positions[0], positions[1]))
    throw Error("SQLite page order moved the target " + positions);
}

function NotificationFrame({
  content,
}: {
  content: (controls: HTMLDivElement | null) => ReactNode;
}) {
  const [controls, setControls] = useState<HTMLDivElement | null>(null);
  return (
    <ChannelsFrame
      labels={{
        navigation: "Channels",
        chooseTeam: "Switch team",
        account: "Account",
        closeThread: "Close thread",
      }}
      teamName="Team"
      accountName="Alex"
      channel={null}
      emptyTitle="Threads"
      page="conversation"
      onNavigation={noop}
      onTeam={noop}
      onAccount={noop}
      navigation={null}
      inboxPlaceholder={{ title: "Threads", message: "Choose a thread" }}
      thread={{
        id: "notification",
        title: "Thread",
        subtitle: "# Long channel name ".repeat(6),
        openChannel: noop,
        close: noop,
        controlsRef: setControls,
        content: content(controls),
      }}
    >
      Threads
    </ChannelsFrame>
  );
}

async function renderPair(
  scenario: Opening,
  first: "up" | "down",
  native?: {
    account: NativeAccount;
    teamId: string;
    release: () => Promise<void>;
    target: LocalPost;
    context: ReturnType<typeof savedThreadSeed>;
  },
) {
  const notification = scenario.kind !== "unread";
  const count = notification ? 60 : scenario.count;
  const overnight = !notification && scenario.overnight;
  function stamp(i: number) {
    return start + 100 + i + (overnight && i >= count ? 86400000 : 0);
  }
  const replies = Array.from(
    { length: count === 3 ? 5 : count + 1 },
    (_, i) => ({
      ...parent,
      rootId: parent.id,
      id: String(i + 1).padStart(26, "0"),
      createAt: stamp(i),
      updateAt: stamp(i),
      userId: notification && i % 2 ? userId : parent.userId,
      message:
        notification && i === count
          ? "Last reply from a notification"
          : "Saved reply " + (i + 1),
    }),
  );
  const saved = native?.context.replies ?? replies.slice(0, count);
  const target = native?.target ?? (notification ? replies[count] : undefined);
  const boundary = { userId, lastViewedAt: saved[count - 1].createAt };
  const rootPost = native?.context.root ?? parent;
  const scope = { channelId, rootId: rootPost.id, collapsedThreads: true };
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

  const later = target ? [] : replies.slice(count);
  const seed = {
    root: parent,
    replies: saved,
    up: { status: "end" as const },
    down: { status: "end" as const },
    savedAuthorsPrepared: true,
  };
  const dispatched: string[] = [];
  const completed: string[] = [];
  const nativeReader =
    native &&
    threadHistoryAccount(
      {
        ...methods,
        readThreadWindow: native.account.readThreadWindow,
        // Any background repair would mask a failed join.
        completeThreadHistory: async () => {},
        async readThreadPage(query, signal) {
          dispatched.push(query.direction);
          const page = await native.account.readThreadPage(query, signal);
          await (query.direction === "up" ? gateUp : gateDown).wait;
          completed.push(query.direction);
          return page;
        },
      },
      native.teamId,
    );
  const reader = openThreadReplyWindow(
    nativeReader ?? {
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
          replies: (direction === "up" ? [...saved].reverse() : later).map(
            (row) => ({
              ...row,
              rootId: parent.id,
              deleteAt: 0,
              props: {},
              originalId: "",
              messageSource: undefined,
            }),
          ),
          next: null,
        };
      },
    },
    scope,
    target ?? boundary,
    rootPost,
    target ? undefined : seed,
  );
  // A point lookup confirms the linked reply but not the missing neighbour.
  const earlier = native?.context ?? { ...seed, replies: saved.slice(0, -1) };
  if (target) reader.showEarlier(earlier);
  const host = document.createElement("section");
  host.style.cssText =
    "position:fixed;left:0;top:0;width:100%;height:340px;z-index:11";
  document.body.append(host);
  const root = createRoot(host);
  const loader = target
    ? ".reading-pane-loading, .page-edge, .thread-feed [data-thread-edge] button"
    : ".reading-pane-loading, .page-edge__progress";
  // PostCentering focuses synchronously and places the row in its first frame.
  let placed = false;
  let previousReply: Position | undefined;
  const check = (): Position | undefined => {
    const feed = host.querySelector<HTMLElement>(".thread-feed");
    if (!feed) throw Error("Lost saved feed");
    if (target) {
      const row = feed.querySelector<HTMLElement>(
        `article[data-post-id="${target.id}"]`,
      );
      if (host.querySelector(loader))
        throw Error("Unexpected inline notification status");
      if (!row || document.activeElement !== row)
        throw Error("Lost notification focus");
      if (!placed) return;
      if (first === "down" && completed.length === 1) {
        const previous = feed
          .querySelector(
            `article[data-post-id="${earlier.replies.at(-1)?.id}"]`,
          )
          ?.getBoundingClientRect();
        if (!previous?.height) throw Error("Missing last saved reply");
        const current: Position = [previous.left, previous.top];
        if (previousReply && moved(previousReply, current))
          throw Error(
            "Header progress moved saved content " + [previousReply, current],
          );
        previousReply ??= current;
      }
      const box = feed.getBoundingClientRect();
      const rect = row.getBoundingClientRect();
      // checkVisibility is unavailable on older supported WebViews.
      for (
        let node: HTMLElement | null = row;
        node;
        node = node.parentElement
      ) {
        const style = getComputedStyle(node);
        if (style.visibility !== "visible" || Number(style.opacity) === 0)
          throw Error("Hidden notification reply at " + node.className);
      }
      if (
        !rect.width ||
        !rect.height ||
        rect.left < Math.max(box.left, 0) - 1 ||
        rect.right > Math.min(box.right, window.innerWidth) + 1 ||
        rect.top < Math.max(box.top, 0) ||
        rect.bottom > Math.min(box.bottom, window.innerHeight) + 1
      )
        throw Error(
          "Notification outside feed " +
            [
              rect.left,
              rect.top,
              rect.right,
              rect.bottom,
              box.width,
              box.height,
            ],
        );
      // Ancestor clipping leaves the row and feed rectangles unchanged.
      const center = document.elementFromPoint(
        rect.left + rect.width / 2,
        rect.top + rect.height / 2,
      );
      if (!row.contains(center))
        throw Error("Notification covered by " + center?.tagName);
      // A moving feed can keep the row's relative offset unchanged.
      return [rect.left, rect.top];
    }
    if (host.querySelector(loader)) throw Error("Lost saved feed");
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
    const unread = rows[count];
    if (!unread || marker.nextElementSibling !== unread)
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
    const { left, top } = unread.getBoundingClientRect();
    if (top < box.top || top >= box.bottom)
      throw Error("Unread outside " + [top, box.top, box.bottom]);
    return [left, top];
  };
  let opening: Promise<unknown> | undefined;
  const original = reader.open;
  reader.open = (...args) => (opening = original(...args));
  let failure: unknown;
  let confirmed: Position | undefined;
  const capture = () => {
    try {
      const position = check();
      if (confirmed && (!position || moved(confirmed, position)))
        throw Error(
          "Lost reply position " +
            [
              scenario.kind,
              window.innerWidth,
              count,
              first,
              completed.join("/"),
              confirmed,
              position,
            ],
        );
      confirmed ??= position;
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
  let frames: ReturnType<typeof watchFrames> | undefined;
  try {
    const content = (controls: HTMLDivElement | null) => (
      <ThreadContent
        reader={reader}
        connection={account as WorkspaceConnection}
        userId={userId}
        post={target ?? parent}
        collapsedThreads
        teamId={native?.teamId ?? "t".repeat(26)}
        controlsHost={controls}
        locale="en"
        online
        author={() => ({ name: "Reader" })}
        nameFormat="username"
        sessionIssue={noop}
        eventReader={{ current: null }}
        renderComposer={() => null}
        checkingOpeningMark={false}
        waitingForMark={false}
        newOpeningUnread={!notification}
        openingBoundary={notification ? undefined : boundary.lastViewedAt}
        lastViewedAt={boundary.lastViewedAt}
        feedRef={{ current: null }}
        focusRef={{ current: undefined }}
        composerRef={{ current: null }}
      />
    );
    flushSync(() =>
      root.render(
        target ? <NotificationFrame content={content} /> : content(null),
      ),
    );
    // A class, inline style or text change can move existing rows and
    // settle before the next frame sample without scrolling the feed.
    observer.observe(host, {
      childList: true,
      attributes: true,
      characterData: true,
      subtree: true,
    });
    capture();
    if (!opening) throw Error("No opening");
    frames = watchFrames(host, (source) => {
      if (source === "frame") placed = true;
      capture();
    });
    if (scenario.kind === "lateScroll") {
      // A real scroll event can precede the first placement frame.
      const feed = host.querySelector<HTMLElement>(".thread-feed");
      if (!feed) throw Error("Missing feed before placement");
      feed.scrollTop = 1;
    }
    const gap = () => host.querySelector('[data-thread-edge="up"]');
    await frames.nextPair();
    if (failure) throw failure;
    if (
      target &&
      (!gap() || !host.querySelector(`article[data-post-id="${saved[0].id}"]`))
    )
      throw Error("Missing saved notification context");
    const progress = () =>
      host.querySelector(".channels-thread-head .list-refresh[data-visible]");
    if (target && (gap()?.getBoundingClientRect().height || progress()))
      throw Error("Unexpected notification status on open");
    (first === "up" ? gateUp : gateDown).release();
    if (native)
      await waitFor(
        () => {
          if (reader.getSnapshot()[first].status !== "end")
            throw Error("Missing first SQLite page " + first);
        },
        { timeout: 5000 },
      );
    await frames.nextPair();
    capture();
    if (completed.length !== 1 || completed[0] !== first)
      throw Error("Wrong first page " + completed);
    if (failure) throw failure;
    if (
      reader.getSnapshot()[first].status !== "end" ||
      (confirmed !== undefined) !== (notification || first === "down") ||
      (notification && first === "down" && !gap())
    )
      throw Error("Missing first publication " + [first, count, confirmed]);
    if (scenario.kind === "lateScroll") {
      // Run both negative controls on a separate mount.
      frames.stop();
      observer.disconnect();
      await checkLateScroll(host, "gap");
      gateUp.release();
      await opening;
      if (gap()) throw Error("Missing final notification publication");
      return await checkLateScroll(host, "final");
    }
    if (count === 14 && !overnight) {
      // Hold the opposite edge past the one-second history caption delay.
      await new Promise<void>((resolve) => setTimeout(resolve, 1100));
      capture();
      if (failure) throw failure;
    }
    if (
      first === "down" &&
      (native ||
        (scenario.kind === "notification" && window.innerWidth === 390))
    ) {
      // The join is still pending. Its only progress belongs in the header.
      await waitFor(
        () => {
          if (failure) throw failure;
          if (!progress())
            throw Error("Missing progress for a slow notification check");
        },
        { timeout: 5000 },
      );
      await frames.nextPair();
      capture();
      if (failure) throw failure;
      if (
        !previousReply ||
        !host.querySelector('.channels-thread-head [role="status"]')
          ?.textContent ||
        gap()?.getBoundingClientRect().height
      )
        throw Error("Missing announcement or unexpected inline gap");
    }
    if (native) await native.release();
    gateUp.release();
    gateDown.release();
    await opening;
    await frames.nextPair();
    capture();
    if (failure) throw failure;
    if (native && dispatched.slice().sort().join() !== "down,up")
      throw Error("Unexpected notification page requests " + dispatched);
    const { up, down } = reader.getSnapshot();
    if (
      up.status !== "end" ||
      down.status !== "end" ||
      confirmed === undefined ||
      completed.join() !== (first === "up" ? "up,down" : "down,up") ||
      (target && (gap() || progress())) ||
      !reader.hasCheckedOpening()
    )
      throw Error("Missing paired content " + [confirmed, completed]);
    if (target) {
      const expected = [...saved, target];
      const mounted = host.querySelectorAll<HTMLElement>(
        ".thread-reply article[data-post-id]",
      );
      if (
        mounted.length !== expected.length ||
        expected.some(
          (reply, index) => mounted[index].dataset.postId !== reply.id,
        )
      )
        throw Error(
          "Wrong notification reply sequence " +
            [first, mounted.length, expected.length],
        );
    }
    return confirmed;
  } finally {
    gateUp.release();
    gateDown.release();
    frames?.stop();
    observer.disconnect();
    root.unmount();
    host.remove();
    reader.close();
    controller.abort();
  }
}
