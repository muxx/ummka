import { fireEvent } from "@testing-library/dom";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import {
  savedThreadSeed,
  threadHistoryAccount,
} from "../../src/channels/read-saved-thread.ts";
import { ThreadFeed } from "../../src/channels/ThreadPane.tsx";
import { openThreadReplyWindow } from "../../src/channels/thread-reply-window.ts";
import { openAccountRestConnection } from "../../src/mattermost/native-rest.ts";

import { checkSavedNotification } from "./paired-thread-content.tsx";

const userId = "f".repeat(26);
const teamId = "Team0123456789012345678901";
type Account = Awaited<ReturnType<typeof openAccountRestConnection>>;

export async function checkPairedOpening(
  url: string,
  release: () => Promise<void>,
) {
  const account = await openAccountRestConnection(url, userId);
  try {
    await checkPair(account, release, "g", 3, "up", false);
    await checkPair(account, release, "h", 3, "down", false);
    await checkPair(account, release, "i", 14, "up", false);
    await checkPair(account, release, "j", 14, "down", false);
    await checkPair(account, release, "k", 14, "down", true);
    await checkPair(account, release, "l", 14, "down", false);
    await checkSavedNotification(account, teamId, release);
  } finally {
    await account.close();
  }
}

async function checkPair(
  account: Account,
  release: () => Promise<void>,
  letter: string,
  count: number,
  first: "up" | "down",
  manual: boolean,
) {
  const scope = {
    channelId: "d".repeat(26),
    rootId: ("visit" + letter).padEnd(26, "0"),
    collapsedThreads: true,
  };
  const partial = letter === "l";
  const address = { ...scope, teamId };
  await account.readThreadPage({ ...scope, direction: "up" });
  const saved = await account.readThreadWindow({
    ...address,
    position: { kind: "latest" },
    limit: 120,
  });
  if (
    saved.kind !== "ready" ||
    saved.replies.length !== count ||
    saved.up.kind !== (partial ? "remote" : "end") ||
    saved.down.kind !== "end"
  )
    throw Error("Missing saved thread end " + letter);
  const boundary = { userId, lastViewedAt: saved.replies[count - 1].createAt };
  const finished: string[] = [];
  const calls: string[] = [];
  // Keep author preparation independent of the preceding visits.
  const visit = new AbortController();
  const connection = threadHistoryAccount(
    {
      lifetime: visit.signal,
      async readThreadWindow(query, options) {
        const snapshot = await account.readThreadWindow(query, options);
        // A detached tail cannot publish until the older page proves adjacency.
        // Observe the actual saved feed while SQLite holds the new interval.
        if (
          first === "down" &&
          finished.length === 1 &&
          !second &&
          snapshot.kind === "ready" &&
          (snapshot.up.kind === "time" || snapshot.up.kind === "remote") &&
          snapshot.replies[0]?.id === expected[count]
        ) {
          if (snapshot.replies.length !== total - count)
            failure = "Incomplete detached tail";
          detached = true;
          capture();
        }
        return snapshot;
      },
      async readSavedProfiles(...args) {
        const saved = await account.readSavedProfiles(...args);
        // Insert real input after the read, before preparation can publish.
        if (manual && !moved) {
          const pane = host.querySelector<HTMLElement>(".thread-feed");
          if (!pane) throw Error("No saved feed during author preparation");
          pane.scrollTop = 70;
          fireEvent.scroll(pane);
          moved = true;
        }
        return saved;
      },
      prepareOpeningPosts: account.prepareOpeningPosts,
      completeThreadHistory: async () => {},
      async readThreadPage(query, signal) {
        calls.push(query.direction);
        const page = await account.readThreadPage(query, signal);
        finished.push(query.direction);
        return page;
      },
    },
    teamId,
  );
  const feed = { current: null } as { current: ThreadFeed | null };
  let checkedAnchor = false;
  let checkingPreparedPage = false;
  const read = connection.readThreadPage;
  connection.readThreadPage = async (...args) => {
    const page = await read(...args);
    if (
      !manual ||
      args[0].direction !== "up" ||
      page.kind !== "page" ||
      !page.recheckPlace
    )
      return page;
    const recheck = page.recheckPlace;
    return {
      ...page,
      recheckPlace() {
        checkingPreparedPage = true;
        try {
          return recheck();
        } finally {
          checkingPreparedPage = false;
        }
      },
    };
  };
  const reader = openThreadReplyWindow(
    connection,
    scope,
    boundary,
    saved.root,
    savedThreadSeed(account, address, saved),
  );
  const stop = reader.observeReadingPlace?.(() => {
    const place = feed.current?.getProjectionPlace();
    if (
      moved &&
      checkingPreparedPage &&
      place?.id &&
      !place.atEnd &&
      !place.pendingUnread &&
      place.id !== scope.rootId
    )
      checkedAnchor = true;
    return place;
  });
  const host = document.createElement("section");
  host.style.cssText =
    "position:fixed;inset:0;height:300px;display:flex;flex-direction:column;z-index:10";
  document.body.append(host);
  const root = createRoot(host);
  const total = count === 3 ? 5 : 15;
  const expected = Array.from(
    { length: total },
    (_, i) => scope.rootId.slice(0, 6) + String(i + 1).padStart(20, "0"),
  );
  const frames: string[] = [];
  let moved = false;
  let detached = false;
  let finalTop: number | undefined;
  let second: Promise<void> | undefined;
  let failure: string | undefined;
  const capture = () => {
    const state = reader.getSnapshot();
    const mark = reader.getUnreadPosition();
    const firstUnread = mark?.kind === "found" ? mark.postId : undefined;
    const rows = [...(state.earlier?.replies ?? []), ...state.replies];
    flushSync(() =>
      root.render(
        <ThreadFeed
          ref={feed}
          paneVisible
          reader={reader}
          state={state}
          messages={rows}
          label="Replies"
          online
          locale="en"
          outgoingTail={false}
          placeOpeningAtEnd={!firstUnread}
          newOpeningUnread
          canPageRemote
          waitingForMark={false}
          openingAtUnread
          checkingSavedUnread={!firstUnread}
          firstUnread={firstUnread}
        >
          {rows.map((row) => (
            <div key={row.id} className="thread-reply">
              {row.id === firstUnread && (
                <div data-live-unread="">Unread replies</div>
              )}
              <article data-post-id={row.id} style={{ height: 60 }}>
                {row.message}
              </article>
            </div>
          ))}
        </ThreadFeed>,
      ),
    );
    const pane = host.querySelector<HTMLElement>(".thread-feed");
    if (!pane) throw Error("Missing thread feed");
    const ids = Array.from(
      pane.querySelectorAll<HTMLElement>("[data-post-id]"),
      (row) => row.dataset.postId,
    );
    frames.push(ids.length + "/" + (firstUnread ? "marked" : "pending"));
    if (
      (ids.length !== count && ids.length !== total) ||
      ids.some((id, i) => id !== expected[i]) ||
      (finalTop !== undefined && ids.length !== total)
    )
      failure = "Lost saved context";
    if (moved && Math.abs(pane.scrollTop - 70) > 1)
      failure = "Lost manual scroll " + pane.scrollTop;
    const marked = pane.querySelector("[data-live-unread]")?.nextElementSibling;
    if (finalTop !== undefined && !firstUnread) failure = "Lost confirmation";
    if (firstUnread) {
      if (marked?.getAttribute("data-post-id") !== expected[count])
        failure = "Lost divider";
      const line = pane.querySelector<HTMLElement>(
        '[data-post-id="' + firstUnread + '"]',
      );
      if (!line || firstUnread !== expected[count])
        failure = "Wrong unread reply";
      else {
        const top =
          line.getBoundingClientRect().top - pane.getBoundingClientRect().top;
        if (!manual && (top < 0 || top >= pane.clientHeight))
          failure = "Unread outside " + top + "/" + pane.clientHeight;
        if (finalTop !== undefined && Math.abs(top - finalTop) > 1)
          failure = "Moved confirmed reply";
        finalTop = top;
      }
    }
    // Keep the second native response blocked through the first DOM commit.
    if (
      !second &&
      finished.length === 1 &&
      (detached || state[first].status === "end")
    ) {
      const published = first === "down" && !detached;
      if (ids.length !== (published ? total : count) || !!marked !== published)
        failure = "Missing first publication " + first;
      second = release().catch((error) => {
        failure = String(error);
      });
    }
  };
  try {
    capture();
    reader.subscribe(capture);
    await reader.open(boundary, { pendingUnread: true, newUnread: true });
    await second;
    if (!second)
      throw Error("No intermediate publication " + [letter, frames, finished]);
    capture();
    const { up, down } = reader.getSnapshot();
    if (
      !reader.hasCheckedOpening() ||
      up.status !== (partial ? "ready" : "end") ||
      down.status !== "end"
    )
      failure = "Incomplete pair " + up.status + "/" + down.status;
    if (manual && (!moved || !checkedAnchor))
      failure = "Missing projection recheck after input";
    if (
      failure ||
      finalTop === undefined ||
      calls.join() !== "up,down" ||
      finished.length !== 2 ||
      finished[0] !== first
    )
      throw Error(
        [
          letter,
          failure ?? "Missing confirmation or extra read",
          calls,
          frames,
        ].join(" "),
      );
  } finally {
    stop?.();
    reader.close();
    visit.abort();
    root.unmount();
    host.remove();
  }
}
