import { fireEvent, waitFor, within } from "@testing-library/dom";
import { flushSync } from "react-dom";
import { openAccountRestConnection } from "../../src/mattermost/native-rest.ts";

import { checkSystemPaste } from "./composer-file-picker.ts";
import { systemRoot } from "./link-examples.ts";

const earlierReply = "Earlier reply by the same author.";
const verified = "Reply revised after a lost response";
const confirmed = "Reply revised by its author";

export async function checkOwnPublishedReply(
  pane: HTMLElement,
  draft: HTMLTextAreaElement,
  server: string,
) {
  const thread = within(pane);
  const body = within(document.body);
  const draftText = "Draft independent of the published reply";
  flushSync(() => {
    draft.focus({ preventScroll: true });
    fireEvent.input(draft, { target: { value: draftText } });
    draft.blur();
  });

  async function savedDraft() {
    const account = await openAccountRestConnection(server, "f".repeat(26));
    try {
      return await waitFor(async () => {
        const stored = await account.readDraft({
          channelId: "c".repeat(26),
          rootId: systemRoot,
        });
        if (stored.message !== draftText || !stored.revision)
          throw Error("The ordinary reply draft is not yet saved on disk");
        return stored;
      });
    } finally {
      await account.close();
    }
  }
  const before = await savedDraft();

  function click(button: HTMLElement) {
    flushSync(() => fireEvent.click(button));
  }
  async function published(message: string) {
    return await waitFor(() => {
      const row = thread
        .getByText(
          (value, element) => value === message && !element?.closest("form"),
        )
        .closest("article");
      if (!row || row.hasAttribute("data-editing"))
        throw Error("The edited reply has not returned to the published row");
      return row;
    });
  }
  async function choose(message: string, label: string) {
    const row = await published(message);
    const opener = within(row).getByRole("button", {
      name: /^Message actions/,
    });
    click(opener);
    const actions = within(
      await body.findByRole("dialog", { name: "Message actions" }),
    );
    click(actions.getByRole("button", { name: label }));
    return opener;
  }
  async function edit(message: string, text: string) {
    const opener = await choose(message, "Edit");
    const input = await thread.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Edit message",
    });
    if (input.value !== message || input !== document.activeElement)
      throw Error(
        "The inline edit did not open the selected Markdown with focus",
      );
    if (message === earlierReply)
      await checkSystemPaste(input, input.closest("form")!);
    flushSync(() => fireEvent.input(input, { target: { value: text } }));
    const form = input.closest("form");
    if (!form) throw Error("Missing inline edit form");
    click(within(form).getByRole("button", { name: "Save" }));
    return opener;
  }

  const first = await edit(earlierReply, verified);
  const check = await thread.findByRole("button", { name: "Check" });
  if (document.activeElement !== check)
    throw Error("Unknown outcome did not focus Check");
  click(check);
  await published(verified);
  await waitFor(() => {
    if (document.activeElement !== first)
      throw Error("Checking the reply lost its originating menu");
  });

  await edit(verified, confirmed);
  await choose(confirmed, "Edit history");
  const history = within(
    await body.findByRole("dialog", { name: "Edit history" }),
  );
  await history.findByText(verified);
  click(history.getByRole("button", { name: "Close" }));

  await choose(confirmed, "Delete");
  const removal = within(
    await body.findByRole("dialog", { name: "Delete reply?" }),
  );
  if (
    document.activeElement !== removal.getByRole("button", { name: "Cancel" })
  )
    throw Error("Deleting a reply did not focus the cancel action");
  click(removal.getByRole("button", { name: "Delete" }));
  await waitFor(() => {
    if (thread.queryByText(confirmed))
      throw Error("Confirmed deleted reply remains visible");
  });
  if (draft.value !== draftText)
    throw Error("Changing a published reply overwrote its ordinary draft");
  const after = await savedDraft();
  if (after.revision !== before.revision)
    throw Error("Deleting a reply changed its draft's saved revision");
}
