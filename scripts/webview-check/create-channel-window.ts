import { fireEvent, waitFor, within } from "@testing-library/dom";
import { flushSync } from "react-dom";
import { openChannelNavigation } from "./account-team-window.tsx";
import { fixtureStep } from "./fixture-step.ts";

export async function checkCreateChannelWindow(
  host: HTMLElement,
  android:
    | {
        open: (trigger: HTMLElement) => Promise<void>;
        dismissKeyboard: () => Promise<void>;
        back: (layer: "list" | "form") => Promise<void>;
      }
    | undefined,
  publishMembership: () => Promise<void>,
) {
  const ui = within(host);
  const keyboardDownHeight = window.visualViewport?.height;
  const click = (element: HTMLElement) =>
    flushSync(() => fireEvent.click(element));
  const input = (element: HTMLElement, value: string) =>
    flushSync(() => fireEvent.input(element, { target: { value } }));
  openChannelNavigation(host, "Channels");
  click(await ui.findByRole("button", { name: /^Team menu,/ }));
  click(ui.getByRole("button", { name: "Channel directory" }));
  const catalog = within(await ui.findByRole("main", { name: "Directory" }));
  const filter = catalog.getByRole<HTMLInputElement>("searchbox", {
    name: "Find a channel",
  });
  input(filter, "#town");
  const trigger = await catalog.findByRole("button", {
    name: "Create channel",
  });
  if (android) await android.open(trigger);
  else click(trigger);
  const first = await ui.findByRole<HTMLDialogElement>("dialog", {
    name: "Create channel",
  });
  const name = within(first).getByLabelText<HTMLInputElement>("Channel name");
  await waitFor(() => {
    if (document.activeElement !== name)
      throw Error("Channel name did not receive focus");
  });
  const access = within(first).getByRole("button", { name: "Access Public" });
  if (
    name.offsetHeight !== access.offsetHeight ||
    name.offsetHeight < (android ? 44 : 37)
  )
    throw Error("The access selector and channel name must share a field size");
  const popup = within(document.body);
  if (android && trigger.getBoundingClientRect().height < 44)
    throw Error("The create action is smaller than its touch target");
  if (android) {
    input(name, "Unsaved channel");
    await waitFor(() => {
      const viewport = window.visualViewport;
      const rect = name.getBoundingClientRect();
      const x = rect.x + rect.width / 2;
      const y = rect.y + rect.height / 2;
      if (
        !viewport ||
        keyboardDownHeight === undefined ||
        viewport.height >= keyboardDownHeight ||
        y < viewport.offsetTop ||
        y >= viewport.offsetTop + viewport.height ||
        document.activeElement !== name ||
        document.elementFromPoint(x, y) !== name
      )
        throw Error(
          `The create name is not focused and tappable with the Android keyboard (name center ${x},${y}, visual viewport ${viewport?.offsetTop}+${viewport?.height}, keyboard down ${keyboardDownHeight})`,
        );
    });
    await fixtureStep("channel-create-ime-back", android.dismissKeyboard);
    if (
      !first.open ||
      !first.isConnected ||
      document.activeElement !== name ||
      name.value !== "Unsaved channel"
    )
      throw Error("Back from the keyboard closed or changed the create form");
    await waitFor(() => {
      if (
        !window.visualViewport ||
        window.visualViewport.height < (keyboardDownHeight ?? 0)
      )
        throw Error("The visual viewport has not recovered after Android Back");
    });
    await fixtureStep("channel-create-access-tap", () => android.open(access));
  } else {
    access.focus();
    flushSync(() => fireEvent.keyDown(access, { key: "ArrowDown" }));
  }
  const list = await popup.findByRole("listbox", { name: "Access" });
  await waitFor(() => {
    if (document.activeElement !== list)
      throw Error("The access list did not receive focus");
  });
  within(list).getByRole("option", { name: "Public", selected: true });
  if (android)
    await fixtureStep("channel-create-access-back", () => android.back("list"));
  else flushSync(() => fireEvent.keyDown(list, { key: "Escape" }));
  await waitFor(() => {
    if (
      popup.queryByRole("listbox", { name: "Access" }) ||
      !first.open ||
      document.activeElement !== access ||
      access.getAttribute("data-tooltip") !== "Public" ||
      (android && name.value !== "Unsaved channel")
    )
      throw Error(
        "Back from the access list changed or closed the create form",
      );
  });
  if (android)
    await fixtureStep("channel-create-form-back", () => android.back("form"));
  else click(within(first).getByRole("button", { name: "Cancel" }));
  await waitFor(() => {
    if (
      ui.queryByRole("dialog") ||
      document.activeElement !== trigger ||
      filter.value !== "#town"
    )
      throw Error("Back lost the directory filter or create action");
  });

  click(trigger);
  const form = within(
    await ui.findByRole("dialog", { name: "Create channel" }),
  );
  input(form.getByLabelText("Channel name"), "Release rehearsal");
  input(form.getByLabelText("Header"), "Weekly status");
  input(form.getByLabelText("Description"), "Release team");
  click(form.getByRole("button", { name: "Access Public" }));
  click(
    within(await popup.findByRole("listbox", { name: "Access" })).getByRole(
      "option",
      { name: "Private" },
    ),
  );
  form.getByRole("button", { name: "Access Private" });
  click(form.getByRole("button", { name: "Create channel" }));
  await form.findByText(/^This address is already in use/);
  const address = form.getByLabelText<HTMLInputElement>("Channel address");
  if (
    address.value !== "release-rehearsal" ||
    document.activeElement !== address ||
    address.getAttribute("aria-invalid") !== "true"
  )
    throw Error("Occupied address did not retain its value or invalid focus");
  input(address, "release-rehearsal-2");
  click(form.getByRole("button", { name: "Create channel" }));
  await form.findByText(/^The channel was created but didn’t open/);
  const confirmed = form.getByLabelText<HTMLInputElement>("Channel address");
  if (!confirmed.readOnly || confirmed.value !== "release-rehearsal-2")
    throw Error("The confirmed address must be read-only before opening");
  await fixtureStep("channel-create-publish-membership", publishMembership);
  click(form.getByRole("button", { name: "Open channel" }));
  const opened = within(
    await ui.findByRole(
      "main",
      { name: "Release rehearsal" },
      { timeout: 10000 },
    ),
  );
  await opened.findByText("Created channel history", {}, { timeout: 10000 });
  await waitFor(() => {
    const composer = opened.getByRole("textbox", {
      name: "Message #Release rehearsal…",
    });
    if (document.activeElement !== composer)
      throw Error("Opening the new channel did not focus its draft");
  });
  if (ui.queryByRole("dialog"))
    throw Error("Channel form still open after the channel was read");
  openChannelNavigation(host, "Channels");
  click(await ui.findByRole("button", { name: "Town Square" }));
  await waitFor(() => {
    if (
      ui.getByRole<HTMLTextAreaElement>("textbox", {
        name: "Message #Town Square…",
      }).value !== "Town draft for later"
    )
      throw Error("Creating a channel changed the previous draft");
  });
}
