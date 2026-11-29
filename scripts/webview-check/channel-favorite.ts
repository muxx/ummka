import { fireEvent, within } from "@testing-library/dom";
import { flushSync } from "react-dom";

export async function checkChannelFavorite(
  host: HTMLElement,
  draft: HTMLTextAreaElement,
  compact: boolean,
) {
  const ui = within(host);
  const text = draft.value;
  const press = (button: HTMLElement) =>
    flushSync(() => fireEvent.click(button));
  const ready = (name: string) =>
    ui.findByRole("button", { name }, { timeout: 10000 });
  const opener = compact
    ? await ready("Channel menu, Town Square")
    : await ready("Add to favorites");
  const quick = compact ? await ready("Channel actions") : undefined;
  const activate = async (name: string) => {
    if (!quick) {
      const button = await ready(name);
      button.focus({ preventScroll: true });
      press(button);
      return;
    }
    press(quick);
    const sheet = within(ui.getByRole("dialog", { name: "Town Square" }));
    press(await sheet.findByRole("button", { name }));
  };
  await activate("Add to favorites");
  const added = await ui.findByText(
    "Channel added to favorites",
    {},
    { timeout: 10000 },
  );
  const notice = added.closest(".workspace-feedback[data-shown='true']");
  const mark = notice?.querySelector("svg[aria-hidden='true']");
  if (!notice || !mark || !notice.closest("[role='status']"))
    throw Error("Confirmed favorite did not show the shared status toast");
  const style = getComputedStyle(notice);
  const icon = mark.getBoundingClientRect();
  if (
    style.fontSize !== "12.8px" ||
    style.paddingInlineStart !== "13px" ||
    style.borderRadius !== "8px" ||
    icon.width !== 17 ||
    icon.height !== 17
  )
    throw Error("Confirmed favorite toast lost its compact geometry");
  if (
    document.activeElement !== opener ||
    !draft.isConnected ||
    draft.value !== text
  )
    throw Error("Favorite changed the workspace focus or draft");
  await activate("Remove from favorites");
  await ui.findByText("Channel removed from favorites", {}, { timeout: 10000 });
  if (
    document.activeElement !== opener ||
    !draft.isConnected ||
    draft.value !== text
  )
    throw Error("Removing a favorite changed the workspace focus or draft");
}
