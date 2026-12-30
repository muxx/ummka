import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { ChannelTimeline } from "../../src/channels/ChannelTimeline.tsx";
import { ThreadFeed } from "../../src/channels/ThreadPane.tsx";
import { openThreadReplyWindow } from "../../src/channels/thread-reply-window.ts";
import { timelineZoom } from "../../src/channels/timeline-scroll-range.ts";
import { timelinePixelScale } from "../../src/channels/timeline-viewport.ts";
import type { LocalPost } from "../../src/mattermost/local-history.ts";

const frame = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

// Some engines expose a nonzero range even with identical rounded
// heights. Find it at fractional zoom, or use a one-pixel range instead.
function fitLastPixel(pane: HTMLElement) {
  const start = pane.firstElementChild,
    end = pane.lastElementChild;
  if (!start || !end) throw Error("Missing range markers");
  const size =
    (end.getBoundingClientRect().bottom - start.getBoundingClientRect().top) /
    timelineZoom(pane);
  const style = getComputedStyle(pane);
  const natural =
    size +
    Number.parseFloat(style.paddingTop) +
    Number.parseFloat(style.paddingBottom);
  for (let i = 1; i <= 16; i++) {
    pane.style.height = `${natural - i / 16}px`;
    pane.scrollTop = pane.scrollHeight;
    if (pane.scrollTop > 0 && pane.scrollHeight === pane.clientHeight)
      return true;
  }
  return false;
}

function reverseScroll(pane: HTMLElement) {
  const scale = timelinePixelScale(pane);
  const bottom = pane.scrollTop;
  pane.scrollTop -= 100;
  pane.scrollTop = bottom - 1 / scale;
  const applied = (bottom - pane.scrollTop) * scale;
  // A 1x viewport must exercise exactly one physical pixel. WebKit
  // can quantize to CSS pixels and high-density Chromium can round
  // a half CSS pixel back to the end. Still exercise a real reversal.
  if (Math.abs(applied - 1) > 0.01) {
    if (scale === 1) throw Error(`Wrong reversal ${applied}`);
    pane.scrollTop = bottom - 1;
    if (pane.scrollTop >= bottom) throw Error("No representable reversal");
  }
}

// At 125% a subpixel change can move the native limit from 4 to 4.8
// even while the two rounded CSSOM heights stay at 1328 and 1324.
async function checkFractionalGrowth(
  pane: HTMLElement,
  first: HTMLElement,
  second: HTMLElement,
) {
  first.style.paddingBottom = "110px";
  second.style.paddingBottom = "11px";
  await frame();
  await frame();
  pane.style.height = `${pane.scrollHeight - 4}px`;
  pane.scrollTop = pane.scrollHeight;
  await frame();
  await frame();
  const before = pane.scrollTop;
  first.style.paddingBottom = "9.25px";
  void pane.scrollHeight;
  second.style.paddingBottom = "112.375px";
  const samples = [];
  for (let i = 0; i < 3; i++) {
    await frame();
    samples.push(pane.scrollTop);
  }
  pane.scrollTop = pane.scrollHeight;
  if (!before) throw Error("Missing initial scroll range");
  if (samples.some((top) => top !== pane.scrollTop))
    throw Error(
      `Fractional growth ${pane.className} ${samples} vs ${pane.scrollTop}`,
    );
}

type Commit = (change?: "append" | (() => void)) => void;

// Only the browser can reproduce a range clamp between two style changes.
// Sample on successive frames, including the first one after resize delivery.
async function resizeCards(pane: HTMLElement, commit: Commit) {
  const articles = pane.querySelectorAll("article[data-post-id]");
  const tail = articles[articles.length - 1];
  const cards = pane.querySelectorAll<HTMLElement>("[data-published-card]");
  if (cards.length !== 2 || !tail) throw Error("Missing resize fixture");
  const [first, second] = cards;
  const label = `${pane.className} ${pane.style.zoom}`;
  const gap = () => pane.scrollHeight - pane.scrollTop - pane.clientHeight;
  const end = () => {
    if (
      Math.abs(gap()) > 1 ||
      tail.getBoundingClientRect().top >= pane.getBoundingClientRect().bottom
    )
      throw Error(`Lost last post ${[label, gap()]}`);
  };
  for (const mode of [
    "end",
    "early",
    "reverse",
    "small",
    "commit",
    "mutation",
    "coincident",
    "delivered",
    "fraction",
  ]) {
    const fraction = mode === "fraction";
    if (fraction && pane.style.zoom === "1") return;
    const manual = mode !== "end" && !fraction;
    const growth =
      mode === "early" || mode === "reverse" || !manual ? 237 : 102;
    first.style.paddingBottom = fraction ? "109px" : "110px";
    second.style.paddingBottom = fraction ? "11px" : "10px";
    await frame();
    await frame();
    const rounded = fraction && fitLastPixel(pane);
    if (fraction) {
      // Force a fresh observer sample at the new viewport height
      // without changing the total extent.
      first.style.paddingBottom = "110px";
      second.style.paddingBottom = "10px";
      await frame();
      await frame();
    }
    pane.scrollTop = pane.scrollHeight;
    await frame();
    await frame();
    end();
    const extent = pane.scrollHeight;
    const bottom = pane.scrollTop;
    if (rounded && (!bottom || extent !== pane.clientHeight))
      throw Error(`Lost fractional range ${label}`);
    if (mode === "early") pane.scrollTop -= 100;
    if (mode === "delivered") {
      reverseScroll(pane);
      await frame();
      await frame();
    }
    const before = pane.scrollTop;
    if (
      mode === "delivered" &&
      first.getBoundingClientRect().top <= pane.getBoundingClientRect().top
    )
      throw Error("Expected both cards below the reading anchor");
    // With a one-pixel shrink the reversal can land exactly at the
    // natural end, while the retained range still allows another step.
    const shrink = mode === "coincident" ? 1 : 100;
    first.style.paddingBottom = `${110 - shrink}px`;
    void pane.scrollHeight;
    if (pane.scrollTop !== before)
      throw Error(`Intermediate clamp ${label} ${mode}`);
    if (
      mode === "reverse" ||
      mode === "small" ||
      mode === "commit" ||
      mode === "mutation" ||
      mode === "coincident"
    )
      reverseScroll(pane);
    const top = pane.scrollTop;
    if (manual && top >= bottom) throw Error(`No manual movement ${label}`);
    const grow = () => {
      second.style.paddingBottom = `${10 + growth}px`;
    };
    if (mode === "mutation" || mode === "coincident") commit(grow);
    else grow();
    if (mode === "commit") commit();
    for (let i = 0; i < 3; i++) {
      await frame();
      if (Math.abs(pane.scrollHeight - extent - (growth - shrink)) > 1)
        throw Error(`Wrong resize ${label}`);
      if (!manual) end();
      else if (pane.scrollTop !== top)
        throw Error(`Reversed manual scroll ${label} ${mode}`);
    }
    const settled = pane.scrollTop;
    pane.scrollTop = pane.scrollHeight;
    if (!manual && settled !== pane.scrollTop)
      throw Error(`Missed native end ${label}`);
    if (fraction) return checkFractionalGrowth(pane, first, second);
    await frame();
    await frame();
    second.style.paddingBottom = "10px";
    await frame();
    if (Math.abs(pane.scrollHeight - extent + shrink) > 1)
      throw Error(`Stale scroll range ${label}`);
    end();
  }
}

// An append can commit after the first reflow, before scroll or resize
// delivery. Follow the actual tail, never the temporary overflow.
async function appendDuringShrink(pane: HTMLElement, commit: Commit) {
  // Keep the synthetic reply text on a stable line grid. The Android
  // system font can put the short end exactly between device pixels.
  pane.style.lineHeight = "22px";
  for (const gap of [20, 40, 41]) {
    const card = pane.querySelector<HTMLElement>("[data-published-card]");
    if (!card) throw Error("Missing card for append");
    // The native change can differ from 100 at fractional device scales.
    // Measure the short end instead of subtracting CSS pixels from the tall one.
    card.style.paddingBottom = "10px";
    await frame();
    await frame();
    pane.scrollTop = pane.scrollHeight;
    const shortEnd = pane.scrollTop;
    card.style.paddingBottom = "110px";
    await frame();
    await frame();
    pane.scrollTop = pane.scrollHeight;
    await frame();
    await frame();
    card.style.paddingBottom = "10px";
    void pane.scrollHeight;
    pane.scrollTop = shortEnd - gap;
    const selected = pane.scrollTop;
    commit("append");
    const samples = [];
    for (let i = 0; i < 3; i++) {
      await frame();
      samples.push(pane.scrollTop);
    }
    pane.scrollTop = pane.scrollHeight;
    const expected = gap <= 40 ? pane.scrollTop : selected;
    if (samples.some((top) => top !== expected))
      throw Error(
        `Append ${pane.className} gap ${gap} (end ${shortEnd}, selected ${selected}): ${samples} vs ${expected}`,
      );
    commit();
    await frame();
    await frame();
  }
  pane.style.removeProperty("line-height");
}

export async function checkFeedResize(host: HTMLElement) {
  const channelId = "g".repeat(26);
  const parent: LocalPost = {
    id: "r".repeat(26),
    channelId,
    userId: "u".repeat(26),
    rootId: null,
    createAt: 1,
    updateAt: 1,
    editAt: 0,
    isPinned: false,
    type: "",
    hashtags: "",
    message: "Build report",
    messageSource: null,
  };
  const rows = Array.from({ length: 20 }, (_, i) => ({
    ...parent,
    id: String(i + 1).padStart(26, "0"),
    createAt: (i + 1) * 60000,
    updateAt: (i + 1) * 60000,
    message: `Report ${i + 1}`,
    cards:
      i === 16 || i === 18
        ? [{ title: "Build", text: "Checks", fields: [] }]
        : [],
  }));
  const replies = rows.map((post) => ({ ...post, rootId: parent.id }));
  const arrival = {
    ...parent,
    id: "n".repeat(26),
    message: "New arrival",
    createAt: 21 * 60000,
    updateAt: 21 * 60000,
    cards: [],
  };
  const appendedRows = [...rows, arrival];
  const appendedReplies = [...replies, { ...arrival, rootId: parent.id }];
  const reader = openThreadReplyWindow(
    {
      lifetime: new AbortController().signal,
      readSavedProfiles: async () => ({ profiles: {}, usernames: {} }),
      prepareOpeningPosts: async (posts) => posts,
      async readThreadPage() {
        throw Error("Unexpected paging during resize");
      },
    },
    { channelId, rootId: parent.id, collapsedThreads: true },
    undefined,
    parent,
    {
      root: parent,
      replies,
      up: { status: "end" },
      down: { status: "end" },
      savedAuthorsPrepared: true,
    },
  );
  const container = document.createElement("div");
  container.style.cssText =
    "height:560px;width:360px;display:flex;flex-direction:column";
  host.append(container);
  const root = createRoot(container);
  try {
    for (const thread of [false, true]) {
      const commit: Commit = (change) => {
        const append = change === "append";
        flushSync(() =>
          root.render(
            <>
              {/* This ref runs after the snapshot and before either feed restores its position. */}
              <span
                hidden
                ref={(node) => {
                  if (node && typeof change === "function") change();
                }}
              />
              {thread ? (
                <ThreadFeed
                  paneVisible
                  reader={reader}
                  state={reader.getSnapshot()}
                  messages={append ? appendedReplies : replies}
                  label="Replies"
                  online={false}
                  locale="en"
                  outgoingTail={false}
                  placeOpeningAtEnd
                  newOpeningUnread={false}
                  canPageRemote={false}
                  waitingForMark={false}
                  openingAtUnread={false}
                  checkingSavedUnread={false}
                >
                  {(append ? appendedReplies : replies).map((post) => (
                    <div key={post.id} className="thread-reply">
                      <article
                        data-post-id={post.id}
                        style={{ paddingBlock: 20 }}
                      >
                        {post.message}
                        {post.cards.length > 0 && (
                          <div data-published-card="0">Checks</div>
                        )}
                      </article>
                    </div>
                  ))}
                </ThreadFeed>
              ) : (
                <ChannelTimeline
                  channelId={channelId}
                  locale="en"
                  offline={false}
                  author={() => ({ name: "Ada Example" })}
                  page={{
                    posts: (append ? appendedRows : rows).slice().reverse(),
                    older: { kind: "end" },
                    newer: { kind: "end" },
                    firstInaccessiblePostTime: 0,
                  }}
                />
              )}
            </>,
          ),
        );
      };
      commit();
      const pane = container.querySelector<HTMLElement>(".timeline-scroll");
      if (!pane) throw Error("Missing resize pane");
      pane.style.overflowY = "scroll";
      for (const zoom of [1, 1.25]) {
        pane.style.zoom = String(zoom);
        if (zoom === 1) await appendDuringShrink(pane, commit);
        await resizeCards(pane, commit);
      }
    }
  } finally {
    root.unmount();
    container.remove();
    reader.close();
  }
}
