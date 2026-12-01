import { fireEvent, waitFor, within } from "@testing-library/dom";
import { flushSync } from "react-dom";
import { fixtureStep } from "./fixture-step.ts";

function expectHitCursor(
  target: Element | null,
  name: string,
  ...allowed: string[]
) {
  if (!target) throw Error(`Missing cursor target: ${name}`);
  target.scrollIntoView({ block: "nearest", inline: "nearest" });
  const { x, y, width, height } = target.getBoundingClientRect();
  const hit = document.elementFromPoint(x + width / 2, y + height / 2);
  if (!hit || !target.contains(hit))
    throw Error(`The pointer did not hit ${name}`);
  const cursor = getComputedStyle(hit).cursor;
  if (!allowed.includes(cursor))
    throw Error(`Unexpected cursor on ${name}: ${cursor}`);
}

export async function checkChannelNotificationsWindow(
  host: HTMLElement,
  pressBack: (
    step: "channel-menu" | "notification-sound" | "notifications",
  ) => Promise<void>,
) {
  const ui = within(host);
  const click = (element: HTMLElement) =>
    flushSync(() => fireEvent.click(element));
  const title = within(
    await ui.findByRole("heading", { name: "Town Square", level: 1 }),
  ).getByRole("button", {
    name: "Channel menu, Town Square",
    description: "Public channel",
  });
  const frame = host.querySelector(".channels-frame");
  if (!frame) throw Error("Channels frame missing from the menu fixture");
  const compact = frame.clientWidth <= 740;
  const header = title.closest("header");
  if (header?.getBoundingClientRect().height !== (compact ? 53 : 70))
    throw Error("Unexpected conversation header height");
  if (compact) {
    const { top, left, bottom, right, height } = title.getBoundingClientRect();
    if (
      height !== 44 ||
      document.elementFromPoint(left + 1, top + 1)?.closest("button") !==
        title ||
      document.elementFromPoint(right - 1, bottom - 1)?.closest("button") !==
        title
    )
      throw Error("The two-line conversation heading must be one touch target");
  }
  const draft = ui.getByRole<HTMLTextAreaElement>("textbox", {
    name: "Message #Town Square…",
  });
  const originalDraft = draft.value;
  if (!originalDraft)
    throw Error("The notification fixture needs a channel draft");
  click(title);
  const menu = await ui.findByRole("menu", { name: "Channel menu" });
  const sheet = menu.closest("dialog");
  if (compact) {
    if (!sheet?.open)
      throw Error("The compact channel menu needs a modal sheet");
    const bounds = sheet.getBoundingClientRect();
    if (
      Math.abs(bounds.left) > 1 ||
      Math.abs(bounds.right - innerWidth) > 1 ||
      Math.abs(bounds.bottom - innerHeight) > 1 ||
      within(menu)
        .getAllByRole("menuitem")
        .some((button) => button.getBoundingClientRect().height < 44)
    )
      throw Error(
        "The compact channel menu must fit the bottom of the viewport",
      );
  } else if (
    sheet ||
    menu.getBoundingClientRect().top < title.getBoundingClientRect().bottom
  ) {
    throw Error("The desktop channel menu must stay below its opener");
  }
  await pressBack("channel-menu");
  await waitFor(() => {
    if (menu.isConnected || document.activeElement !== title)
      throw Error("Channel menu Back did not restore its opener");
  });
  click(title);
  click(await ui.findByRole("menuitem", { name: "Notifications" }));
  const dialog = within(
    await ui.findByRole("dialog", { name: "Notifications" }),
  );
  const mute = await dialog.findByRole("checkbox", { name: /Mute channel/ });
  if (document.activeElement !== mute)
    throw Error("Notification form did not focus mute");
  if (matchMedia("(any-hover: hover)").matches) {
    await fixtureStep("channel-notifications-cursors", () => {
      const desktop = within(dialog.getByRole("group", { name: "On desktop" }));
      const blocked = dialog.getByRole("checkbox", {
        name: /^Ignore mentions for @channel, @here and @all/,
      });
      if (blocked.getAttribute("aria-disabled") !== "true")
        throw Error("The member cannot override disabled account mentions");
      expectHitCursor(mute, "the mute checkbox", "pointer");
      expectHitCursor(mute.nextElementSibling, "its label", "pointer");
      expectHitCursor(
        desktop.getByRole("radio", { name: /Nothing/ }),
        "the desktop radio",
        "pointer",
      );
      expectHitCursor(blocked, "the unavailable checkbox", "auto", "default");
      expectHitCursor(
        blocked.nextElementSibling?.querySelector("small") ?? null,
        "the unavailable explanation",
        "default",
      );
    });
  }
  const sound = dialog.getByRole("button", { name: "Sound Starling" });
  const scroller = sound.closest(".notify-body");
  if (!(scroller instanceof HTMLElement))
    throw Error("Notification settings are outside their scroll area");
  sound.scrollIntoView({ block: "center" });
  const scroll = scroller.scrollTop;
  click(sound);
  const options = await within(document.body).findByRole("listbox", {
    name: "Sound",
  });
  const stored = within(options).getByRole("option", {
    name: "Starling",
    description: "This sound is unavailable",
    selected: true,
  });
  if (stored.getAttribute("aria-disabled") !== "true")
    throw Error("An unavailable saved melody could be selected");
  await pressBack("notification-sound");
  await waitFor(() => {
    if (
      within(document.body).queryByRole("listbox", { name: "Sound" }) ||
      document.activeElement !== sound ||
      scroller.scrollTop !== scroll ||
      sound.textContent !== "Starling"
    )
      throw Error(
        "Back from the sound options lost the chosen setting, form scroll or focus",
      );
  });
  await pressBack("notifications");
  const returned = await ui.findByRole("menuitem", { name: "Notifications" });
  if (document.activeElement !== returned)
    throw Error("Notification Back did not restore the selected menu item");
  click(returned);
  const reopened = within(
    await ui.findByRole("dialog", { name: "Notifications" }),
  );
  const mobile = within(
    await reopened.findByRole("group", { name: "On mobile" }),
  );
  const nothing = mobile.getByRole<HTMLInputElement>("radio", {
    name: /Nothing/,
  });
  click(nothing);
  click(reopened.getByRole("button", { name: "Sound Starling" }));
  const soundChoices = within(
    await within(document.body).findByRole("listbox", { name: "Sound" }),
  );
  click(soundChoices.getByRole("option", { name: "No sound" }));
  reopened.getByRole("button", { name: "Sound No sound" });
  const save = reopened.getByRole("button", { name: "Save" });
  click(save);
  await reopened.findByRole("alert");
  if (
    !nothing.checked ||
    document.activeElement !== save ||
    !reopened.getByRole("button", { name: "Sound No sound" })
  )
    throw Error(
      "Server rejection discarded the notification edits or submit focus",
    );
  click(save);
  await waitFor(() => {
    if (ui.queryByRole("dialog") || document.activeElement !== title)
      throw Error("Saving did not restore the channel title");
  });
  click(title);
  click(await ui.findByRole("menuitem", { name: "Notifications" }));
  const confirmed = within(
    await ui.findByRole("dialog", { name: "Notifications" }),
  );
  await confirmed.findByRole("button", { name: "Sound No sound" });
  const savedMobile = within(
    await confirmed.findByRole("group", { name: "On mobile" }),
  );
  if (
    !savedMobile.getByRole<HTMLInputElement>("radio", { name: /Nothing/ })
      .checked
  )
    throw Error("Confirmed setting was missing after reopening");
  click(confirmed.getByRole("button", { name: "Cancel" }));
  const canceled = await ui.findByRole("menuitem", { name: "Notifications" });
  if (document.activeElement !== canceled)
    throw Error("Cancel did not restore the notification menu item");
  flushSync(() => fireEvent.keyDown(window, { key: "Escape" }));
  await waitFor(() => {
    if (canceled.isConnected || document.activeElement !== title)
      throw Error("Leaving the menu did not restore the channel title");
  });
  if (!draft.isConnected || draft.value !== originalDraft)
    throw Error("Editing notifications discarded the channel draft");
}
