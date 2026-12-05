import { fireEvent, waitFor, within } from "@testing-library/dom";
import { flushSync } from "react-dom";
import { searchHighlightName } from "../../src/channels/search-post-highlight.ts";
import { openNativeRestConnection } from "../../src/mattermost/native-rest.ts";

export async function verifyAttachmentReturn(
  row: HTMLElement,
  name: string,
  size: string,
  press: () => Promise<void>,
) {
  const file = await within(row).findByRole<HTMLButtonElement>("button", {
    name: `Open attachment ${name}, ${size}`,
  });
  const pane = row.closest<HTMLElement>(".timeline-scroll");
  if (!pane) throw Error("The published file has no conversation pane");
  file.scrollIntoView({ block: "nearest", behavior: "instant" });
  file.focus({ preventScroll: true });
  const initialScroll = pane.scrollTop;
  flushSync(() => fireEvent.click(file));
  const dialog = await within(document.body).findByRole("dialog", { name });
  within(dialog).getByRole("button", { name: "Close" });
  if (
    !dialog.matches(":modal.media-viewer") ||
    !dialog.contains(document.activeElement)
  )
    throw Error(`The file ${name} did not open its focused media viewer`);
  if (dialog.classList.contains("media-gallery")) {
    await waitFor(
      () => {
        if (!dialog.querySelector<HTMLImageElement>("img")?.naturalWidth)
          throw Error(`The file ${name} did not display its image`);
      },
      { timeout: 8000 },
    );
  }
  await press();
  await waitFor(() => {
    const box = file.getBoundingClientRect(),
      view = pane.getBoundingClientRect();
    if (
      dialog.isConnected ||
      !file.isConnected ||
      !box.height ||
      box.bottom <= view.top ||
      box.top >= view.bottom ||
      document.activeElement !== file ||
      Math.abs(pane.scrollTop - initialScroll) > 1
    )
      throw Error(
        `Closing ${name} did not restore the visible file in its original pane`,
      );
  });
}

export async function verifySearchAttachment(
  host: HTMLElement,
  controlPort: string,
  channel: HTMLTextAreaElement,
) {
  const ui = within(host);
  const draft = channel.value;
  let results = within(
    await ui.findByRole("complementary", { name: "Search results" }),
  );
  if (navigator.userAgent.includes("Android")) {
    const files = results.getByRole("button", { name: "Files" });
    const tab = files.getBoundingClientRect();
    if (tab.width < 44 || tab.height < 44)
      throw Error("The unqueried Files tab needs a full touch target");
    flushSync(() =>
      fireEvent.click(
        results.getByRole("button", { name: "Collapse results" }),
      ),
    );
    const resume = await ui.findByRole("button", { name: /^Back to results/ });
    const target = resume.getBoundingClientRect();
    if (target.width < 44 || target.height < 44)
      throw Error("The toolbar must leave room to reopen search results");
    const frame = resume.closest<HTMLElement>(".channels-frame");
    if (!frame) throw Error("Missing Channels frame around folded search");
    const previousWidth = frame.style.width;
    try {
      const opener = ui.getByRole("button", { name: "Search" });
      for (const width of [399, 400, 414, 443, 444, 445, 491, 492, 493]) {
        frame.style.width = `${width}px`;
        const field = opener.getBoundingClientRect();
        const label = opener.querySelector("span")?.getBoundingClientRect();
        if (
          Math.round(field.width) < 44 ||
          !label ||
          label.width < 1 ||
          field.right > resume.getBoundingClientRect().left + 1
        )
          throw Error(`The folded search opener lost its space at ${width}px`);
      }
    } finally {
      frame.style.width = previousWidth;
    }
    flushSync(() => fireEvent.click(resume));
    results = within(
      await ui.findByRole("complementary", { name: "Search results" }),
    );
  }
  flushSync(() =>
    fireEvent.click(results.getByRole("button", { name: "Files" })),
  );
  const fileAction = { name: "Show message with file window-fixture.pdf" };
  const openFile = await results.findByRole("button", fileAction);
  flushSync(() => fireEvent.click(openFile));
  const matchedPost = await waitFor(
    () => {
      const row = host.querySelector<HTMLElement>(
        "article[data-navigation-target]",
      );
      const box = row?.getBoundingClientRect();
      const feed = row?.closest(".timeline-scroll")?.getBoundingClientRect();
      if (
        !box?.height ||
        !feed ||
        box.bottom <= feed.top ||
        box.top >= feed.bottom ||
        row?.dataset.postId !== "v".repeat(26) ||
        document.activeElement !== row
      ) {
        throw Error("The file did not focus its visible, canonical message");
      }
      return row;
    },
    { timeout: 10_000 },
  );
  const highlighted = CSS.highlights?.get(searchHighlightName);
  if (!highlighted?.size)
    throw Error("The native WebView did not paint Search match ranges");
  const ranges = Array.from(highlighted);
  if (
    !ranges.some(
      (range) =>
        range instanceof Range &&
        range.toString() === "fixture" &&
        matchedPost.contains(range.startContainer) &&
        matchedPost.contains(range.endContainer),
    )
  )
    throw Error(
      "The Search match did not belong to the confirmed published post",
    );
  const backDriver = await openNativeRestConnection(
    `https://127.0.0.1:${controlPort}`,
  );
  try {
    await verifyAttachmentReturn(
      matchedPost,
      "window-fixture.pdf",
      "1 KB",
      async () => {
        const response = await backDriver.fetchApi(
          `${backDriver.basePath}/api/v4/system/ping?step=back-attachment-search`,
        );
        if (response.status !== 204)
          throw Error("Native Back was not dispatched to file details");
      },
    );
  } finally {
    await backDriver.close();
  }
  flushSync(() =>
    fireEvent.click(ui.getByRole("button", { name: /^Back to results/ })),
  );
  results = within(
    await ui.findByRole("complementary", { name: "Search results" }),
  );
  await waitFor(() => {
    if (
      document.activeElement !== results.getByRole("button", fileAction) ||
      channel.value !== draft ||
      CSS.highlights.has(searchHighlightName)
    )
      throw Error(
        "Returning did not restore the original file and channel draft",
      );
  });
  return results;
}
