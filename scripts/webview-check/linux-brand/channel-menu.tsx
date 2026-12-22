import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { ChannelsFrame } from "../../../src/channels/ChannelsFrame.tsx";
import {
  type ChannelMenu,
  CollectionChannelMenu,
} from "../../../src/channels/CollectionChannelMenu.tsx";
import { observeOverlayScrollbars } from "../../../src/controls/overlay-scrollbars.ts";
import "../../../src/channels/draft.css";
import "../../../src/channels/post-collection-pane.css";
import "../../../src/channels/timeline.css";

const noop = () => {};
function ChannelWithInfo() {
  const [open, setOpen] = useState<ChannelMenu>(null);
  const title = useRef<HTMLButtonElement>(null);
  const quick = useRef<HTMLButtonElement>(null);
  return (
    <ChannelsFrame
      labels={{
        navigation: "Channels",
        chooseTeam: "Team",
        account: "Account",
        closeThread: "Close",
      }}
      teamName="Team"
      accountName="Alex"
      channel={{ id: "general", title: "General" }}
      emptyTitle="Choose"
      page="conversation"
      onNavigation={noop}
      onTeam={noop}
      onAccount={noop}
      navigation={null}
      channelHeading={(id, ref) => (
        <CollectionChannelMenu
          headingId={id}
          headingRef={ref}
          title="General"
          description="Channel"
          kind="O"
          archived={false}
          language="en"
          compact={false}
          trigger={title}
          quickTrigger={quick}
          open={open}
          setOpen={setOpen}
          onInfo={noop}
          onMembers={noop}
          onPins={noop}
          onFiles={noop}
          onBookmarks={noop}
          onEdit={noop}
          onNotifications={noop}
          onArchive={noop}
        />
      )}
      composer={
        <div className="draft-wrap">
          <div className="draft-box">
            <textarea
              aria-label="Message"
              style={{ height: 180 }}
              defaultValue={"A draft\n".repeat(30)}
            />
          </div>
        </div>
      }
      sidePanel={<aside className="channels-thread">Channel information</aside>}
    >
      <div className="timeline-scroll">
        <div style={{ height: 1600 }}>Messages</div>
      </div>
    </ChannelsFrame>
  );
}

export async function checkChannelMenu() {
  const host = document.createElement("div");
  host.style.cssText =
    "position:fixed;inset:0 auto auto 0;width:742px;--app-viewport-height:520px";
  document.body.append(host);
  const root = createRoot(host);
  const stop = observeOverlayScrollbars();
  try {
    flushSync(() => root.render(<ChannelWithInfo />));
    const feed = host.querySelector<HTMLElement>(".timeline-scroll");
    const trigger = host.querySelector<HTMLButtonElement>(
      ".collection-channel-trigger",
    );
    const messages = feed?.querySelector("div");
    const draft = host.querySelector("textarea");
    if (!feed || !messages || !draft || !trigger)
      throw Error("Missing channel timeline, composer or title");
    const width = feed.clientWidth;
    const draftWidth = draft.clientWidth;
    const overlay = feed.offsetWidth === width;
    draft.scrollTop = 42;
    messages.style.height = "24px";
    if (feed.scrollHeight > feed.clientHeight || draft.scrollTop !== 42)
      throw Error("Expected a short channel and an overflowing draft");
    flushSync(() => trigger.click());
    const menu = host.querySelector<HTMLElement>(".collection-channel-popover");
    const actions = menu?.querySelector<HTMLElement>(
      ".collection-channel-actions",
    );
    if (!menu || !actions)
      throw Error("The channel title did not open its menu");
    for (let i = 0; i < 5; i++) await new Promise(requestAnimationFrame);
    // Incoming posts change the scroll range without resizing the pane.
    messages.style.height = "1600px";
    feed.scrollTop = 144;
    for (const narrow of [true, false, true]) {
      host.style.width = narrow ? "742px" : "1100px";
      for (let i = 0; i < 5; i++) await new Promise(requestAnimationFrame);
      const bounds = menu.getBoundingClientRect();
      const expected = overlay && narrow ? "none" : "auto";
      for (const area of [feed, draft]) {
        const box = area.getBoundingClientRect();
        const overlaps =
          bounds.right > box.right &&
          bounds.left < box.right &&
          bounds.top < box.bottom &&
          bounds.bottom > box.top;
        if (
          overlaps !== narrow ||
          getComputedStyle(area).scrollbarWidth !== expected
        )
          throw Error(
            `Channel menu narrow=${narrow} ${area.tagName} overlap=${overlaps} bar=${getComputedStyle(area).scrollbarWidth}, expected ${expected}`,
          );
      }
      if (
        getComputedStyle(actions).scrollbarWidth !== "auto" ||
        feed.scrollTop !== 144 ||
        draft.scrollTop !== 42 ||
        (narrow &&
          (feed.clientWidth !== width || draft.clientWidth !== draftWidth))
      )
        throw Error("Channel menu changed scrolling or gutter width");
    }
    flushSync(() => trigger.click());
    if (
      getComputedStyle(feed).scrollbarWidth !== "auto" ||
      getComputedStyle(draft).scrollbarWidth !== "auto" ||
      feed.scrollTop !== 144 ||
      draft.scrollTop !== 42
    )
      throw Error("Channel scrollbars did not return after dismissal");
  } finally {
    root.unmount();
    host.remove();
    stop();
  }
}
