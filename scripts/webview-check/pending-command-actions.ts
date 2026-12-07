import { fireEvent, waitFor, within } from "@testing-library/dom";
import { flushSync } from "react-dom";
import type { openAccountRestConnection } from "../../src/mattermost/native-rest.ts";

export async function checkPendingCommandActions(
  host: HTMLElement,
  field: HTMLTextAreaElement,
  account: Awaited<ReturnType<typeof openAccountRestConnection>>,
) {
  const location = { channelId: "c".repeat(26) };
  const original = await account.readDraft(location);
  const saved = await account.saveDraft({
    ...location,
    expectedRevision: original.revision,
    message: "/me repeat from the window",
  });
  if (saved.kind !== "saved" || !saved.draft.revision)
    throw Error("repeat draft not saved");
  const claim = await account.transitionDraftCommand(
    { ...location, revision: saved.draft.revision },
    "start",
  );
  if (claim.kind !== "saved" || !claim.draft.commandPending)
    throw Error("repeat attempt not marked");
  fireEvent(window, new Event("focus"));
  const ui = within(host);
  const repeat = await ui.findByRole("button", { name: "Run again" });
  if (!field.readOnly)
    throw Error("marked command must remain selectable and read-only");
  flushSync(() => fireEvent.click(repeat));
  const confirm = ui.getByRole("button", { name: "Run anyway" });
  if (document.activeElement !== confirm)
    throw Error("missing repeat confirmation focus");
  flushSync(() => fireEvent.keyDown(confirm, { key: "Escape" }));
  const again = ui.getByRole("button", { name: "Run again" });
  if (
    document.activeElement !== again ||
    (await account.readDraft(location)).revision !== claim.draft.revision
  )
    throw Error("cancelled repeat changed the draft or lost focus");
  flushSync(() => fireEvent.click(again));
  flushSync(() =>
    fireEvent.click(ui.getByRole("button", { name: "Run anyway" })),
  );
  const receipt = await ui.findByText(
    "The fixture received the confirmed repeat.",
    { selector: ".private-system-message p" },
    { timeout: 10000 },
  );
  const row = receipt.closest("article");
  const mark = row?.querySelector(":scope > svg")?.getBoundingClientRect();
  const author = row?.querySelector("header strong")?.getBoundingClientRect();
  if (
    !mark ||
    !author ||
    mark.width !== 17 ||
    mark.height !== 17 ||
    Math.abs(mark.top + mark.height / 2 - (author.top + author.height / 2)) > 1
  )
    throw Error("private response icon must align with the first author line");
  await waitFor(async () => {
    const stored = await account.readDraft(location);
    if (
      field.readOnly ||
      field.value !== "" ||
      stored.message !== "" ||
      !stored.clearedBySubmission ||
      stored.commandPending
    )
      throw Error("confirmed repeat did not settle the visible draft");
  });
}

export async function checkThreadNoticeGutter(
  pane: HTMLElement,
  field: HTMLTextAreaElement,
) {
  const feed = pane.querySelector<HTMLElement>(".thread-feed");
  const frame = feed?.parentElement;
  if (!feed || !frame) throw Error("missing thread scroller");
  function center(container: HTMLElement, placement: string) {
    const icon = container
      .querySelector(`${placement} .private-system-message > svg`)
      ?.getBoundingClientRect();
    if (!icon?.width) throw Error(`missing private response in ${placement}`);
    return icon.left + icon.width / 2;
  }
  // Keep the older replies and the composer visible on tall desktop windows too.
  frame.style.maxHeight = "80px";
  try {
    feed.scrollTop = 0;
    fireEvent.scroll(feed);
    flushSync(() => fireEvent.input(field, { target: { value: "/leave" } }));
    const run = await within(pane).findByRole("button", {
      name: "Run command",
    });
    flushSync(() => fireEvent.click(run));
    const besideComposer = await waitFor(() =>
      center(pane, ".historical-private-message"),
    );
    feed.scrollTop = feed.scrollHeight;
    fireEvent.scroll(feed);
    await waitFor(() => {
      if (Math.abs(center(pane, ".thread-feed") - besideComposer) > 1)
        throw Error("private response changed avatar columns at the live edge");
    });
    // A private response can arrive while the command still owns the draft.
    // The following scenario types into the editor as soon as this one finishes.
    await waitFor(() => {
      if (field.disabled || field.readOnly || field.value !== "")
        throw Error("The thread command has not released its editor");
    });
  } finally {
    frame.style.removeProperty("max-height");
  }
}
