import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { ChannelsFrame } from "../../../src/channels/ChannelsFrame.tsx";
import { observeOverlayScrollbars } from "../../../src/controls/overlay-scrollbars.ts";
import "../../../src/channels/search.css";
import "../../../src/channels/thread-pane.css";
import "../../../src/channels/draft.css";

export async function checkSearchScrollbars() {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const stop = observeOverlayScrollbars();
  const noop = () => {};
  try {
    flushSync(() =>
      root.render(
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
          searchDrawer={{
            queryKey: "search",
            content: "Results",
            collapse: noop,
          }}
          thread={{
            id: "root",
            title: "Thread",
            close: noop,
            content: (
              <div className="thread-window">
                <div className="timeline-scroll" style={{ flex: 1 }} />
                <div className="thread-composer-frame" style={{ height: 140 }}>
                  <div className="draft-wrap">
                    <div className="draft-box">
                      <textarea
                        aria-label="Reply"
                        style={{ height: 48 }}
                        defaultValue={"A draft\n".repeat(25)}
                      />
                    </div>
                  </div>
                </div>
              </div>
            ),
          }}
        >
          Channel
        </ChannelsFrame>,
      ),
    );
    const draft = host.querySelector("textarea");
    const drawer = host.querySelector(".search-drawer-layer");
    const composer = host.querySelector<HTMLElement>(".thread-composer-frame");
    const thread = host.querySelector<HTMLElement>(".channels-thread");
    if (
      !draft ||
      !composer ||
      !thread ||
      !drawer ||
      draft.scrollHeight <= draft.clientHeight
    )
      throw Error("Missing overflowing reply editor behind search");
    draft.scrollTop = 24;
    const overlay = document.documentElement.hasAttribute(
      "data-overlay-scrollbars",
    );
    for (const short of [false, true, false]) {
      composer.style.height = short ? `${thread.clientHeight - 24}px` : "140px";
      for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame);
      if (
        drawer.hasAttribute("data-short") !== short ||
        draft.scrollTop !== 24 ||
        getComputedStyle(draft).scrollbarWidth !==
          (short && overlay ? "none" : "auto")
      )
        throw Error(
          `Search short=${short} drawer=${drawer.hasAttribute("data-short")} offset=${draft.scrollTop} width=${getComputedStyle(draft).scrollbarWidth}`,
        );
    }
  } finally {
    root.unmount();
    stop();
    host.remove();
  }
}
