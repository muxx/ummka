import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { ChannelsFrame } from "../../../src/channels/ChannelsFrame.tsx";
import {
  type ChannelMenu,
  CollectionChannelMenu,
} from "../../../src/channels/CollectionChannelMenu.tsx";
import { observeOverlayScrollbars } from "../../../src/controls/overlay-scrollbars.ts";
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
  host.style.cssText = "position:fixed;inset:0 auto auto 0;width:742px";
  document.body.append(host);
  const root = createRoot(host);
  const stop = observeOverlayScrollbars();
  try {
    flushSync(() => root.render(<ChannelWithInfo />));
    const feed = host.querySelector<HTMLElement>(".timeline-scroll");
    const trigger = host.querySelector<HTMLButtonElement>(
      ".collection-channel-trigger",
    );
    if (!feed || !trigger) throw Error("Missing channel timeline or title");
    feed.scrollTop = 144;
    const width = feed.clientWidth;
    const overlay = feed.offsetWidth === width;
    flushSync(() => trigger.click());
    const menu = host.querySelector<HTMLElement>(".collection-channel-popover");
    const actions = menu?.querySelector<HTMLElement>(
      ".collection-channel-actions",
    );
    if (!menu || !actions)
      throw Error("The channel title did not open its menu");
    for (const narrow of [true, false, true]) {
      host.style.width = narrow ? "742px" : "1100px";
      for (let i = 0; i < 5; i++) await new Promise(requestAnimationFrame);
      const overlaps =
        menu.getBoundingClientRect().right > feed.getBoundingClientRect().right;
      if (
        overlaps !== narrow ||
        getComputedStyle(feed).scrollbarWidth !==
          (overlay && narrow ? "none" : "auto") ||
        getComputedStyle(actions).scrollbarWidth !== "auto" ||
        feed.scrollTop !== 144 ||
        (narrow && feed.clientWidth !== width)
      )
        throw Error(
          `Channel title menu narrow=${narrow} edge=${menu.getBoundingClientRect().right} feed=${feed.getBoundingClientRect().right} bar=${getComputedStyle(feed).scrollbarWidth} scroll=${feed.scrollTop}`,
        );
    }
    flushSync(() => trigger.click());
    if (
      getComputedStyle(feed).scrollbarWidth !== "auto" ||
      feed.scrollTop !== 144
    )
      throw Error("The channel scrollbar did not return after dismissal");
  } finally {
    root.unmount();
    host.remove();
    stop();
  }
}
