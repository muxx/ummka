import { fireEvent, waitFor, within } from "@testing-library/dom";
import { flushSync } from "react-dom";
import { openNativeRestConnection } from "../../src/mattermost/native-rest.ts";

export async function checkOwnPresenceMenu(
  host: HTMLElement,
  draft: HTMLTextAreaElement,
  controlPort: string,
) {
  const ui = within(host);
  const original = draft.value;
  const avatar = await ui
    .findByRole("button", { name: "Account", description: "Out of office" })
    .catch(() => {
      const account = ui.queryByRole("button", { name: "Account" });
      throw Error(
        `Signed presence was not visible: document=${document.visibilityState}, online=${navigator.onLine}, profile=${account?.dataset.profile ?? "missing"}`,
      );
    });
  flushSync(() => fireEvent.click(avatar));
  const account = within(await ui.findByRole("dialog"));
  flushSync(() =>
    fireEvent.click(account.getByRole("button", { name: "Out of office" })),
  );
  const choices = within(await ui.findByRole("dialog", { name: "Presence" }));
  flushSync(() =>
    fireEvent.click(choices.getByRole("button", { name: "Do not disturb" })),
  );
  const duration = within(
    await ui.findByRole("dialog", { name: "Do not disturb" }),
  );
  const select = duration.getByRole<HTMLSelectElement>("combobox", {
    name: "Duration",
  });
  if (select.value !== "60" || select.getBoundingClientRect().height < 44)
    throw Error("The status duration default or touch target changed");

  const control = await openNativeRestConnection(
    `https://127.0.0.1:${controlPort}`,
  );
  try {
    const result = await control.fetchApi(
      `${control.basePath}/api/v4/system/ping?step=presence-back`,
    );
    if (result.status !== 204)
      throw Error("The native presence Back was not delivered");
  } finally {
    await control.close();
  }
  const returned = within(await ui.findByRole("dialog", { name: "Presence" }));
  if (
    document.activeElement !==
    returned.getByRole("button", { name: "Do not disturb" })
  )
    throw Error("Native Back did not restore the chosen presence option");
  flushSync(() =>
    fireEvent.click(returned.getByRole("button", { name: "Away" })),
  );
  const warning = within(
    await ui.findByRole("dialog", { name: "Turn off automatic replies?" }),
  );
  if (
    document.activeElement !==
    warning.getByRole("button", { name: "Keep Out of Office" })
  )
    throw Error("The safe action did not receive initial focus");
  flushSync(() =>
    fireEvent.click(warning.getByRole("button", { name: "Change to “Away”" })),
  );
  const check = await warning.findByRole("button", { name: "Check" });
  if (
    !warning.getByRole("alert").textContent?.includes("unclear") ||
    !avatar.title.includes("Out of office")
  )
    throw Error(
      "The lost status reply was treated as a refusal or confirmation",
    );
  flushSync(() => fireEvent.click(check));
  await waitFor(
    () => {
      if (
        ui.queryByRole("dialog") ||
        ui.getByRole("button", { name: "Account", description: "Away" }) !==
          avatar ||
        document.activeElement !== avatar ||
        !ui.queryByText("Status is “Away”. Automatic replies turned off.") ||
        draft.value !== original ||
        ui.getByRole("textbox", { name: "Message #Town Square…" }) !== draft
      )
        throw Error(
          "The confirmed status change lost the account control, focus or channel draft",
        );
    },
    { container: host },
  );
}
