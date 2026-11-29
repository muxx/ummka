import { within } from "@testing-library/dom";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { applyPalette, resolvePalette } from "../../src/appearance/palette.ts";
import { ChannelsFrame } from "../../src/channels/ChannelsFrame.tsx";
import type { openAccountRestConnection } from "../../src/mattermost/native-rest.ts";

type Account = Awaited<ReturnType<typeof openAccountRestConnection>>;

export async function checkOwnPresenceIndicator(
  account: Account,
  userId: string,
) {
  const control = async (phase: "begin" | "paused" | "finish") => {
    const response = await account.fetchApi(
      `${account.basePath}/api/v4/system/ping?own-presence-check=${phase}`,
    );
    if (!response.ok)
      throw Error(`Could not synchronize own presence ${phase}`);
    await response.json();
  };
  // WebView resolves CSS borders to physical pixels at its current density.
  const measure = document.createElement("span");
  measure.style.border = "2px solid";
  document.body.append(measure);
  const border = getComputedStyle(measure).borderTopWidth;
  measure.remove();
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const ui = within(host);
  const html = document.documentElement;
  const style = html.getAttribute("style");
  const appearance = html.dataset.appearance;
  const show = (enabled: boolean) =>
    flushSync(() =>
      root.render(
        <ChannelsFrame
          labels={{
            navigation: "Channels",
            chooseTeam: "Switch team",
            account: "Account",
            closeThread: "Close thread",
          }}
          accountName="Alex"
          accountPresence={{
            observer: account.presence,
            userId,
            enabled,
            sessionIssue: (issue) => {
              throw Error(issue);
            },
          }}
          teamName="Fixture"
          channel={null}
          emptyTitle="Choose a channel"
          page="conversation"
          onAccount={() => {}}
          onNavigation={() => {}}
          onTeam={() => {}}
          navigation={null}
        >
          {null}
        </ChannelsFrame>,
      ),
    );
  function glyph() {
    const element = ui
      .getByRole("button", { name: "Account" })
      .querySelector(".channels-account-glyph");
    if (!element) throw Error("The Channels account glyph is missing");
    return element;
  }
  try {
    await control("begin");
    show(false);
    if (glyph().hasAttribute("data-presence"))
      throw Error("Disabled presence showed a badge");
    show(true);
    const button = await ui.findByRole("button", {
      name: "Account",
      description: "Do not disturb",
    });
    for (const mode of ["light", "dark"] as const) {
      applyPalette(html, mode, resolvePalette(mode));
      const marker = getComputedStyle(glyph(), "::after");
      if (
        marker.backgroundColor !== "rgb(211, 87, 104)" ||
        marker.width !== "7px" ||
        marker.borderTopWidth !== border ||
        marker.borderTopLeftRadius !== "2px" ||
        getComputedStyle(glyph()).fontWeight !== "400"
      )
        throw Error(
          `Unexpected do-not-disturb marker geometry: ${marker.backgroundColor}, ${marker.width}, border ${marker.borderTopWidth}/${border}, radius ${marker.borderTopLeftRadius}, scale ${devicePixelRatio}`,
        );
    }
    button.focus();
    show(false);
    if (
      glyph().hasAttribute("data-presence") ||
      button.hasAttribute("aria-describedby")
    )
      throw Error("Paused presence still showed a badge");
    await control("paused");
    show(true);
    await ui.findByRole("button", { name: "Account", description: "Online" });
    html.style.setProperty("--presence", "#99eecc");
    if (
      getComputedStyle(glyph(), "::after").backgroundColor !==
        "rgb(153, 238, 204)" ||
      document.activeElement !== button
    )
      throw Error("Presence refresh changed focus or lost the theme color");
  } finally {
    root.unmount();
    host.remove();
    if (style === null) html.removeAttribute("style");
    else html.setAttribute("style", style);
    if (appearance === undefined) delete html.dataset.appearance;
    else html.dataset.appearance = appearance;
  }
  await control("finish");
}
