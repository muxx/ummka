import { fireEvent, waitFor, within } from "@testing-library/dom";
import { flushSync } from "react-dom";
import { findChannelMenuTrigger } from "./channel-menu-trigger.ts";

export async function checkArchiveChannelWindow(
  host: HTMLElement,
  pressBack: () => Promise<void>,
  releaseRead: () => Promise<void>,
) {
  const ui = within(host);
  const click = (element: HTMLElement) =>
    flushSync(() => fireEvent.click(element));
  const room = "Release runway";
  const navigation = within(ui.getByRole("navigation", { name: "Channels" }));
  click(await navigation.findByRole("button", { name: room }));
  const title = () => findChannelMenuTrigger(ui, room);
  const trigger = await title();
  click(trigger);
  const menu = within(await ui.findByRole("menu"));
  const items = menu.getAllByRole("menuitem");
  const archive = menu.getByRole("menuitem", { name: "Archive channel" });
  const leave = menu.getByRole("menuitem", { name: "Leave channel" });
  fireEvent.keyDown(items[0], { key: "End" });
  if (document.activeElement !== leave)
    throw Error("End did not focus the leave action");
  fireEvent.keyDown(leave, { key: "ArrowDown" });
  if (document.activeElement !== items[0])
    throw Error("Down did not cycle to the first menu item");
  click(archive);
  const first = within(
    await ui.findByRole("dialog", { name: `Archive channel “${room}”?` }),
  );
  if (document.activeElement !== first.getByRole("button", { name: "Cancel" }))
    throw Error("A destructive action received the initial focus");
  await pressBack();
  await waitFor(() => {
    if (ui.queryByRole("dialog") || document.activeElement !== trigger)
      throw Error("Cancel did not return to the channel title");
  });
  async function confirm(name: "Archive" | "Restore") {
    click(await title());
    click(await ui.findByRole("menuitem", { name: name + " channel" }));
    const dialog = within(
      await ui.findByRole("dialog", { name: `${name} channel “${room}”?` }),
    );
    const submit = dialog.getByRole<HTMLButtonElement>("button", { name });
    if (name === "Archive") {
      flushSync(() => {
        if (!submit.form) throw Error("The archive action must have a form");
        fireEvent.submit(submit.form);
        fireEvent.submit(submit.form);
      });
    } else click(submit);
    await dialog.findByText("Checking the channel…");
    const wasWritable =
      ui.queryByRole("textbox", { name: "Message #Release runway…" }) !== null;
    if (wasWritable !== (name === "Archive"))
      throw Error(
        "The write acknowledgement changed access before the membership read",
      );
    await releaseRead();
    await waitFor(
      () => {
        if (ui.queryByRole("dialog") || document.activeElement !== trigger)
          throw Error("The changed channel has not been read");
      },
      { timeout: 10000 },
    );
  }
  await confirm("Archive");
  await ui.findByText("You’re viewing an archived channel.");
  if (ui.queryByRole("textbox", { name: "Message #Release runway…" }))
    throw Error("Archived channel still has a writable message editor");
  await ui.findByText("Created channel history");
  await confirm("Restore");
  const draft = await ui.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Message #Release runway…",
  });
  if (draft.value !== "Draft for release")
    throw Error("Restoring a channel lost the previous draft");
  await ui.findByText("Created channel history");
}
