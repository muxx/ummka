import { fireEvent, waitFor, within } from "@testing-library/dom";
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
  function state() {
    const controls = Array.from(
      host.querySelectorAll<HTMLElement>(
        ".channel-favorite-star, [data-favorite-action]",
      ),
      (item) => ({
        label: item.getAttribute("aria-label") ?? item.textContent?.trim(),
        disabled: item.matches(":disabled, [aria-disabled=true]"),
        busy: item.getAttribute("aria-busy"),
        pressed: item.getAttribute("aria-pressed"),
      }),
    );
    const feedback = Array.from(
      host.querySelectorAll<HTMLElement>(".workspace-feedback, [role='alert']"),
      (item) => item.textContent?.trim(),
    ).filter(Boolean);
    return JSON.stringify({
      sheet: Boolean(ui.queryByRole("dialog")),
      controls,
      feedback,
    });
  }
  async function change(name: string, confirmation: string) {
    if (quick) press(quick);
    let before = state();
    const diagnostic = (step: string) =>
      Error(
        `Favorite ${step} timed out for "${name}": before=${before}, after=${state()}`,
      );
    const scope = quick
      ? within(ui.getByRole("dialog", { name: "Town Square" }))
      : ui;
    const button = await waitFor(
      () => {
        const button = scope.getByRole<HTMLButtonElement>("button", { name });
        if (
          !button.isConnected ||
          button.disabled ||
          button.getAttribute("aria-disabled") === "true"
        )
          throw Error("Favorite action is not ready");
        return button;
      },
      {
        container: host,
        timeout: 10000,
        onTimeout: () => diagnostic("activation"),
      },
    );
    before = state();
    if (!quick) button.focus({ preventScroll: true });
    press(button);
    return ui.findByText(
      confirmation,
      {},
      { timeout: 10000, onTimeout: () => diagnostic("confirmation") },
    );
  }
  const added = await change("Add to favorites", "Channel added to favorites");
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
  await change("Remove from favorites", "Channel removed from favorites");
  if (
    document.activeElement !== opener ||
    !draft.isConnected ||
    draft.value !== text
  )
    throw Error("Removing a favorite changed the workspace focus or draft");
}
