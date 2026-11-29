import { fireEvent, waitFor, within } from "@testing-library/dom";
import { flushSync } from "react-dom";
import { openChannelNavigation } from "./account-team-window.tsx";

export async function checkEditChannelWindow(
  host: HTMLElement,
  pressBack: (
    step: "channel-edit-menu-back" | "channel-edit-form-back",
    field?: HTMLInputElement,
  ) => Promise<void>,
  tapAction?: (name: HTMLInputElement, action: HTMLElement) => Promise<void>,
  tapOpener?: (
    opener: HTMLElement,
    composer?: HTMLTextAreaElement,
  ) => Promise<void>,
) {
  const ui = within(host);
  const click = (element: HTMLElement) =>
    flushSync(() => fireEvent.click(element));
  const input = (element: HTMLElement, value: string) =>
    flushSync(() => fireEvent.input(element, { target: { value } }));
  async function activate(form: ReturnType<typeof within>, label: string) {
    const action = form.getByRole("button", { name: label });
    if (tapAction) await tapAction(form.getByLabelText("Channel name"), action);
    else click(action);
  }
  const navigation = () =>
    within(ui.getByRole("navigation", { name: "Channels" }));
  const title = async (name: string) =>
    within(await ui.findByRole("heading", { name, level: 1 })).getByRole(
      "button",
    );
  const roomName = "Release rehearsal";
  const newName = "Release runway";
  openChannelNavigation(host, "Channels");
  click(await navigation().findByRole("button", { name: roomName }));
  const trigger = await title(roomName);
  await ui.findByText("Created channel history");
  const draft = await ui.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Message #Release rehearsal…",
  });
  async function openMenu(opener: HTMLElement, composer?: HTMLTextAreaElement) {
    if (tapOpener) await tapOpener(opener, composer);
    else click(opener);
    return ui.findByRole("menuitem", { name: "Edit channel" });
  }
  input(draft, "Draft for release");
  await openMenu(trigger, draft);
  await pressBack("channel-edit-menu-back");
  await waitFor(() => {
    if (ui.queryByRole("menu") || document.activeElement !== trigger)
      throw Error("Back did not return focus from the channel menu");
  });
  async function edit(opener: HTMLElement) {
    const item = await openMenu(opener);
    if (tapOpener) await tapOpener(item);
    else click(item);
    return within(await ui.findByRole("dialog", { name: "Edit channel" }));
  }
  const first = await edit(trigger);
  if (
    first.getByLabelText<HTMLInputElement>("Channel address").value !==
    "release-rehearsal-2"
  )
    throw Error("Edit form opened for a different channel");
  const name = first.getByLabelText<HTMLInputElement>("Channel name");
  if (document.activeElement !== name)
    throw Error("Channel title field did not receive focus");
  input(first.getByLabelText("Description"), "Unsaved");
  await pressBack("channel-edit-form-back", name);
  await waitFor(() => {
    if (ui.queryByRole("dialog") || document.activeElement !== trigger)
      throw Error("Back did not restore the channel title from editing");
  });
  const form = await edit(trigger);
  if (
    form.getByLabelText<HTMLTextAreaElement>("Description").value !==
    "Release team"
  )
    throw Error("Cancelled edits leaked into the next form");
  input(form.getByLabelText("Channel name"), newName);
  input(form.getByLabelText("Header"), "");
  await activate(form, "Save");
  await waitFor(
    () => {
      if (
        ui.queryByRole("dialog") ||
        !ui.queryByRole("main", { name: newName })
      )
        throw Error("Saved channel details have not returned to the workspace");
    },
    { timeout: 10000 },
  );
  await ui.findByText("Created channel history");
  const renamedDraft = await ui.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Message #Release runway…",
  });
  if (renamedDraft.value !== "Draft for release")
    throw Error("Renaming the channel lost its draft");
  const updated = await edit(await title(newName));
  if (
    updated.getByLabelText<HTMLInputElement>("Channel address").value !==
      "release-rehearsal-2" ||
    updated.getByLabelText<HTMLInputElement>("Header").value !== "" ||
    updated.getByLabelText<HTMLTextAreaElement>("Description").value !==
      "Description from a teammate"
  )
    throw Error(
      "Changing the channel details lost its URL or a teammate's edit",
    );
  await activate(updated, "Cancel");
  await waitFor(() => {
    if (ui.queryByRole("dialog"))
      throw Error("Cancel did not close the edit form");
  });
  openChannelNavigation(host, "Channels");
  await navigation().findByRole("button", { name: newName });
}
