import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { TimelineMessage } from "../../src/channels/conversation-rows.ts";
import type { MentionProfiles } from "../../src/channels/PublishedMention.tsx";
import { TimelinePost } from "../../src/channels/TimelinePost.tsx";
import type { WorkspaceConnection } from "../../src/channels/use-workspace-read.ts";
import type { PendingPost } from "../../src/mattermost/account-delivery.ts";

const noop = () => undefined;

export function checkOutgoingHeader(
  account: WorkspaceConnection,
  userId: string,
  local: PendingPost,
) {
  const name = "Christopher Alexander Montgomery-Washington";
  const author = () => ({
    name,
    profile: { id: userId, lastPictureUpdate: 0 },
  });
  const scope: MentionProfiles = {
    account,
    userId,
    route: local.channelId,
    online: true,
    dialog: noop,
    destination: {
      format: "full_name",
      directory: { status: "loading", value: null },
      refresh: noop,
      choose: noop,
      sessionIssue: noop,
    },
    register: noop,
    unmatched: () => false,
    groupChannel: undefined,
    person: noop,
    group: noop,
  };
  const sent = {
    id: "p".repeat(26),
    channelId: local.channelId,
    rootId: local.rootId,
    userId,
    createAt: local.createdAt,
    editAt: 0,
    updateAt: local.createdAt,
    isPinned: false,
    type: "",
    message: local.message,
    hashtags: "",
    messageSource: null,
  };
  const pending = {
    ...sent,
    id: local.pendingId,
    outgoing: {
      ...local,
      state: {
        kind: "sending",
        attempt: {
          startedAt: performance.now(),
          finished: new AbortController().signal,
        },
        actions: {},
      },
    },
  } satisfies TimelineMessage;
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const time = new Intl.DateTimeFormat("en", { timeStyle: "short" });
  function draw(post: TimelineMessage, thread: boolean, continuation = false) {
    flushSync(() =>
      root.render(
        <div
          className={thread ? "thread-window" : "channel-timeline"}
          style={{ width: "100%", position: "relative" }}
        >
          <TimelinePost
            post={post}
            inThread={thread}
            author={author}
            mentionProfiles={scope}
            locale="en"
            time={time}
            continuation={continuation}
          />
        </div>,
      ),
    );
  }
  function position(confirmed: boolean, wraps: boolean) {
    const row = host.querySelector("article"),
      strong = row?.querySelector("header strong"),
      timestamp = row?.querySelector("time");
    const button = strong?.querySelector("button");
    if (!row || !strong || !timestamp || Boolean(button) !== confirmed)
      throw Error("Missing expected outgoing identity or profile trigger");
    // Measure the glyphs on both sides of the receipt. Selecting the
    // enclosing strong would include the entire name slot before delivery.
    const text = (button ?? strong.querySelector("[data-author-name] > span"))
      ?.firstChild;
    if (!(text instanceof Text) || text.data !== name)
      throw Error("Missing outgoing author text");
    const range = document.createRange();
    range.selectNodeContents(text);
    if (wraps && range.getClientRects().length < 2)
      throw Error("Outgoing geometry fixture did not wrap the author's name");
    const glyphs = range.getBoundingClientRect(),
      bounds = row.getBoundingClientRect(),
      clock = timestamp.getBoundingClientRect();
    return [
      glyphs.x - bounds.x,
      glyphs.y - bounds.y,
      glyphs.width,
      glyphs.height,
      clock.x - bounds.x,
      clock.y - bounds.y,
      bounds.height,
    ];
  }
  try {
    for (const width of [320, 820]) {
      host.style.width = width + "px";
      for (const thread of [false, true]) {
        draw(pending, thread);
        const waiting = position(false, width === 320);
        draw(sent, thread);
        const confirmed = position(true, width === 320);
        if (waiting.some((v, i) => Math.abs(v - confirmed[i]) > 0.01))
          throw Error(
            "Receipt shifted the author or timestamp at width " + width,
          );
      }
    }
    pending.outgoing.state.attempt.startedAt -= 3000;
    draw(pending, true, true);
    const clock = host.querySelector(".timeline-sending"),
      timestamp = host.querySelector(".timeline-continuation-time");
    if (
      !clock ||
      !timestamp ||
      getComputedStyle(timestamp).visibility !== "hidden" ||
      !timestamp.getBoundingClientRect().width
    )
      throw Error(
        "A grouped slow send must reserve the timestamp slot and display only the clock",
      );
  } finally {
    root.unmount();
    host.remove();
  }
}
