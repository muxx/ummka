import { waitFor, within } from "@testing-library/dom";
import { checkListProgress, checkPixels } from "./list-progress.ts";

// Full-screen search is inside the frame. Only the space still reserved
// by that frame should be inset, even if the device has a wider system strip.
export async function checkSearchInsets(layer: HTMLElement) {
  const pane = layer.querySelector<HTMLElement>(".search-results-pane");
  if (!pane) throw Error("Missing full-screen results");
  // Android slides the pane 24px inside the stationary layer on entry.
  // Measure each inset once, after the pane reaches its reading position.
  await waitFor(
    () => {
      if (pane.getAnimations().length)
        throw Error("The search results pane is still moving");
    },
    { container: pane },
  );
  try {
    for (const [left, right] of [
      [84, 0],
      [0, 84],
      [0, 0],
    ] as const) {
      layer.style.setProperty("--pane-inset-left", left + "px");
      layer.style.setProperty("--pane-inset-right", right + "px");
      const outer = layer.getBoundingClientRect();
      const inner = pane.getBoundingClientRect();
      checkPixels("Search left inset", inner.left - outer.left, left);
      checkPixels("Search right inset", outer.right - inner.right, right);
    }
  } finally {
    layer.style.removeProperty("--pane-inset-left");
    layer.style.removeProperty("--pane-inset-right");
  }
}

export function checkSearchTouchActions(layer: HTMLElement) {
  const actions = layer.querySelectorAll<HTMLButtonElement>(
    ".search-drawer-heading-row button",
  );
  if (actions.length !== 3) throw Error("Missing full-screen search actions");
  for (const action of actions) {
    const box = action.getBoundingClientRect();
    if (box.width < 43.5 || box.height < 43.5)
      throw Error(
        `Small search action: ${action.ariaLabel} (${box.width} × ${box.height})`,
      );
    for (const offset of [-21, 21]) {
      if (
        !action.contains(
          document.elementFromPoint(
            box.x + box.width / 2 + offset,
            box.y + box.height / 2,
          ),
        )
      )
        throw Error(`Clipped search action: ${action.ariaLabel}`);
    }
  }
}

export async function checkShortChannelSearch(
  host: HTMLElement,
  channel: HTMLTextAreaElement,
) {
  const ui = within(host);
  const layer = (
    await ui.findByRole("complementary", { name: "Search results" })
  ).closest<HTMLElement>(".search-drawer-layer");
  const frame = layer?.closest<HTMLElement>(".channels-frame");
  const info = ui.getByRole("button", { name: "Channel info", hidden: true });
  if (!layer || !frame || layer.dataset.surface !== "conversation")
    throw Error("The desktop file result needs an open channel drawer");
  const body = frame.querySelector(".channels-conversation-body");
  if (!body) throw Error("Missing channel reading surface");
  const originalWidth = frame.style.width;
  const originalMargin = frame.style.marginInlineStart;
  const originalHeight = frame.style.height;
  const html = document.documentElement;
  const originalFont = html.style.fontSize;
  try {
    // The hosted Mac may have a narrower screen than the 1320px fixture.
    // Keep the frame's right edge in the WebView for real pointer hit tests.
    const right = Math.min(innerWidth, frame.getBoundingClientRect().right);
    frame.style.width = "1320px";
    frame.style.marginInlineStart =
      right - frame.getBoundingClientRect().right + "px";
    await waitFor(() => {
      if (body.getBoundingClientRect().width < 900)
        throw Error(
          "The wide fixture needs at least 900px in the reading pane",
        );
    });
    html.style.fontSize = `${2 * Number.parseFloat(getComputedStyle(html).fontSize)}px`;
    const tightHeight = Math.ceil(
      body.getBoundingClientRect().top - frame.getBoundingClientRect().top + 88,
    );
    for (const height of [
      tightHeight + 20,
      tightHeight,
      tightHeight - 8,
      tightHeight + 20,
    ]) {
      frame.style.height = height + "px";
      await waitFor(() => {
        const box = info.getBoundingClientRect();
        const hit = document.elementFromPoint(
          box.left + box.width / 2,
          box.top + box.height / 2,
        );
        const exposed = height >= tightHeight;
        if (
          layer.clientWidth < 900 ||
          !channel.closest("[inert]") ||
          info.contains(hit) !== exposed ||
          Boolean(info.closest("[inert]")) === exposed
        )
          throw Error(
            `Channel info at ${height}px: drawer width ${layer.clientWidth}, target exposed ${info.contains(hit)}, header inert ${Boolean(info.closest("[inert]"))}, expected exposed ${exposed}`,
          );
        for (const action of layer.querySelectorAll<HTMLButtonElement>(
          ".search-drawer-heading-row button",
        )) {
          const box = action.getBoundingClientRect();
          for (const y of [box.top + 1, box.bottom - 1]) {
            if (
              !action.contains(
                document.elementFromPoint(box.left + box.width / 2, y),
              )
            )
              throw Error(
                `The drawer clipped ${action.ariaLabel} at height ${height}px`,
              );
          }
        }
      });
    }
    frame.style.height = originalHeight;
    html.style.fontSize = originalFont;
    await waitFor(() => {
      if (
        channel.closest("[inert]") ||
        Math.abs(layer.getBoundingClientRect().width - 420) > 1
      )
        throw Error("Restoring the window did not uncover the channel editor");
    });
    const composer = channel.closest<HTMLElement>(".channel-composer");
    const list = layer.querySelector(".search-result-list");
    const head = layer.querySelector("header");
    if (!composer || !list || !head)
      throw Error("Missing channel search layout");
    checkListProgress(head, false);
    const normalHeading = head.getBoundingClientRect().height;
    const display = composer.style.display;
    try {
      composer.style.display = "none";
      const threshold = Math.ceil(
        body.getBoundingClientRect().top -
          frame.getBoundingClientRect().top +
          normalHeading +
          44,
      );
      for (const delta of [4, 0, -2, -4, -8, -4, -2, 0, 4]) {
        frame.style.height = threshold + delta + "px";
        for (let pass = 0; pass < 2; pass++) {
          window.dispatchEvent(new Event("resize"));
          await new Promise<void>((done) =>
            requestAnimationFrame(() => requestAnimationFrame(() => done())),
          );
          const area = layer.getBoundingClientRect(),
            rows = list.getBoundingClientRect();
          const visible =
            Math.min(area.bottom, rows.bottom) - Math.max(area.top, rows.top);
          const short =
            body.getBoundingClientRect().height < normalHeading + 44;
          if (visible < 44 || layer.hasAttribute("data-short") !== short)
            throw Error(
              `Search changed presentation or clipped the list at delta ${delta}, pass ${pass}`,
            );
        }
      }
    } finally {
      composer.style.display = display;
      frame.style.height = originalHeight;
    }
  } finally {
    frame.style.width = originalWidth;
    frame.style.marginInlineStart = originalMargin;
    frame.style.height = originalHeight;
    html.style.fontSize = originalFont;
  }
}
