import { fireEvent, waitFor, within } from "@testing-library/dom";
import { flushSync } from "react-dom";
import { openChannelNavigation } from "./account-team-window.tsx";

export async function checkSidebarCategory(
  host: HTMLElement,
  draft: HTMLTextAreaElement,
  platform: "macos" | "android",
) {
  const compact = platform === "android";
  const ui = within(host);
  const title = "Teams";
  const before = draft.value;
  const press = (node: HTMLElement) => flushSync(() => fireEvent.click(node));
  const open = async (name: string, action: string) => {
    press(await ui.findByRole("button", { name: `Actions for ${name}` }));
    press(
      await within(ui.getByRole("dialog")).findByRole("button", {
        name: action,
      }),
    );
  };
  if (compact) openChannelNavigation(host, "Channels");
  await open("Channels", "New category");
  const form = within(ui.getByRole("dialog", { name: "New category" }));
  const name = form.getByRole<HTMLInputElement>("textbox", {
    name: "Category name",
  });
  if (document.activeElement !== name)
    throw Error("New category did not focus its name field");
  flushSync(() => fireEvent.input(name, { target: { value: title } }));
  press(form.getByRole("button", { name: "Create" }));
  const pending = await ui.findByRole("dialog", {
    name: `Category “${title}” created`,
  });
  const retry = within(pending).getByRole("button", { name: "Check the list" });
  if (
    !name.readOnly ||
    document.activeElement !== retry ||
    ui.queryByRole("region", { name: title })
  )
    throw Error(
      "A confirmed category appeared before a fresh catalog or lost its read retry",
    );
  if (compact && retry.getBoundingClientRect().height < 44)
    throw Error("The mobile catalog retry is smaller than 44px");
  press(retry);
  const added = await ui.findByRole("heading", { name: title, level: 2 });
  if (document.activeElement !== added)
    throw Error("The confirmed category was not focused");
  if (platform === "macos") {
    const category = within(ui.getByRole("region", { name: title }));
    if (category.queryByRole("button", { name: "Town Square" }))
      throw Error("A newly created category should have no channels");
    await open("Town Square", "Move to…");
    const move = () => within(ui.getByRole("dialog", { name: "Move to…" }));
    move().getByRole("button", { name: "Channels", current: true });
    const target = move().getByRole("button", { name: title });
    target.focus();
    flushSync(() => fireEvent.click(target));
    await category.findByRole("button", {
      name: "Town Square",
      current: "page",
    });
    if (
      document.activeElement !==
      category.getByRole("button", { name: "Actions for Town Square" })
    )
      throw Error("The moved active channel did not regain its menu focus");
    await open("Town Square", "Move to…");
    press(move().getByRole("button", { name: title, current: true }));
  }
  await open(title, "Delete category");
  const confirm = within(
    ui.getByRole("dialog", { name: `Delete category “${title}”?` }),
  );
  press(confirm.getByRole("button", { name: "Delete" }));
  await waitFor(() => {
    if (
      ui.queryByRole("dialog") ||
      ui.queryByRole("region", { name: title }) ||
      ui.getByRole("heading", { name: "Channels", level: 2 }) !==
        document.activeElement
    )
      throw Error("The signed deletion did not focus the next heading");
  });
  if (compact) {
    const room = within(ui.getByRole("region", { name: "Channels" }));
    press(room.getByRole("button", { name: "Town Square" }));
  }
  if (!draft.isConnected || draft.value !== before)
    throw Error("Changing categories replaced the open channel draft");
}
