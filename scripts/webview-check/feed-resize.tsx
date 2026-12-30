import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { ChannelTimeline } from "../../src/channels/ChannelTimeline.tsx";
import { ThreadFeed } from "../../src/channels/ThreadPane.tsx";
import { openThreadReplyWindow } from "../../src/channels/thread-reply-window.ts";
import type { LocalPost } from "../../src/mattermost/local-history.ts";

const frame = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

// Only the browser can reproduce a range clamp between two style changes.
// Sample on successive frames, including the first one after resize delivery.
async function resizeCards(pane: HTMLElement) {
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
  for (const away of [0, 100, 1]) {
    first.style.paddingBottom = "110px";
    second.style.paddingBottom = "10px";
    await frame();
    await frame();
    pane.scrollTop = pane.scrollHeight;
    await frame();
    await frame();
    end();
    const extent = pane.scrollHeight;
    // A real move to the same offset as the temporary clamp, or a
    // direction reversal stopping just short of the end, before scroll.
    if (away) {
      const bottom = pane.scrollTop;
      pane.scrollTop -= 100;
      if (away === 1) pane.scrollTop = bottom - away;
      if (pane.scrollTop >= bottom) throw Error(`No manual movement ${label}`);
    }
    const top = pane.scrollTop;
    first.style.paddingBottom = "10px";
    void pane.scrollHeight;
    second.style.paddingBottom = "247px";
    for (let i = 0; i < 3; i++) {
      await frame();
      if (Math.abs(pane.scrollHeight - extent - 137) > 1)
        throw Error(`Wrong resize ${label}`);
      if (!away) end();
      else if (pane.scrollTop !== top)
        throw Error(`Reversed manual scroll ${label}`);
    }
    pane.scrollTop = pane.scrollHeight;
    await frame();
    await frame();
    second.style.paddingBottom = "10px";
    await frame();
    if (Math.abs(pane.scrollHeight - extent + 100) > 1)
      throw Error(`Stale scroll range ${label}`);
    end();
  }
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
    "height:280px;width:360px;display:flex;flex-direction:column";
  host.append(container);
  const root = createRoot(container);
  try {
    for (const thread of [false, true]) {
      flushSync(() =>
        root.render(
          thread ? (
            <ThreadFeed
              paneVisible
              reader={reader}
              state={reader.getSnapshot()}
              messages={replies}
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
              {replies.map((post) => (
                <div key={post.id} className="thread-reply">
                  <article data-post-id={post.id} style={{ paddingBlock: 20 }}>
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
                posts: rows.slice().reverse(),
                older: { kind: "end" },
                newer: { kind: "end" },
                firstInaccessiblePostTime: 0,
              }}
            />
          ),
        ),
      );
      const pane = container.querySelector<HTMLElement>(".timeline-scroll");
      if (!pane) throw Error("Missing resize pane");
      for (const zoom of [1, 1.25]) {
        pane.style.zoom = String(zoom);
        await resizeCards(pane);
      }
    }
  } finally {
    root.unmount();
    container.remove();
    reader.close();
  }
}
