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
  const click = (target: HTMLElement) =>
    flushSync(() => fireEvent.click(target));
  async function openPresence(status: string) {
    click(avatar);
    const account = within(await ui.findByRole("dialog"));
    click(account.getByRole("button", { name: status }));
    return within(await ui.findByRole("dialog", { name: "Presence" }));
  }
  async function openDuration(choices: ReturnType<typeof within>) {
    click(choices.getByRole("button", { name: "Do not disturb" }));
    return within(await ui.findByRole("dialog", { name: "Do not disturb" }));
  }
  async function durationOptions(trigger: HTMLElement) {
    click(trigger);
    return within(
      await within(document.body).findByRole("listbox", { name: "Duration" }),
    );
  }
  const selections = await openPresence("Out of office");
  const duration = await openDuration(selections);
  const trigger = duration.getByRole("button", { name: "Duration 1 hour" });
  const android = navigator.userAgent.includes("Android");
  if (
    document.activeElement !== trigger ||
    trigger.getBoundingClientRect().height < (android ? 44 : 32)
  )
    throw Error("The status duration default, target or focus changed");

  const control = await openNativeRestConnection(
    `https://127.0.0.1:${controlPort}`,
  );
  const applyDuration = () => duration.getByRole("button", { name: "Turn on" });
  async function pressBack(step: string) {
    const result = await control.fetchApi(
      `${control.basePath}/api/v4/system/ping?step=presence-back&case=${step}`,
    );
    if (result.status !== 204)
      throw Error(`Native presence Back was not delivered in ${step}`);
  }
  try {
    const options = await durationOptions(trigger);
    if (
      options.getByRole("option", { selected: true }).textContent !== "1 hour"
    )
      throw Error("The initial duration was not marked selected");
    fireEvent.keyDown(
      within(document.body).getByRole("listbox", { name: "Duration" }),
      {
        key: "End",
      },
    );
    await pressBack("options");
    await waitFor(() => {
      if (
        within(document.body).queryByRole("listbox", { name: "Duration" }) ||
        document.activeElement !== trigger ||
        trigger.textContent !== "1 hour"
      )
        throw Error("Native Back changed the time or left the duration form");
    });

    click(
      (await durationOptions(trigger)).getByRole("option", { name: "4 hours" }),
    );
    click(applyDuration());
    const warning = within(
      await ui.findByRole("dialog", { name: "Turn off automatic replies?" }),
    );
    if (
      document.activeElement !==
      warning.getByRole("button", { name: "Keep Out of Office" })
    )
      throw Error(
        "The safe action did not receive initial focus for timed DND",
      );
    await pressBack("warning");
    await waitFor(() => {
      duration.getByRole("button", { name: "Duration 4 hours" });
      if (document.activeElement !== applyDuration())
        throw Error(
          "Native Back did not return from the warning to the chosen duration",
        );
    });
    await pressBack("form");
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
    !avatar.dataset.tooltip?.includes("Out of office")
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

  const dnd = await openDuration(await openPresence("Away"));
  const defaultDuration = dnd.getByRole("button", { name: "Duration 1 hour" });
  click(
    (await durationOptions(defaultDuration)).getByRole("option", {
      name: "Until I turn it off",
    }),
  );
  dnd.getByRole("button", { name: "Duration Until I turn it off" });
  click(dnd.getByRole("button", { name: "Turn on" }));
  await waitFor(
    () => {
      if (
        ui.queryByRole("dialog") ||
        ui.getByRole("button", {
          name: "Account",
          description: "Do not disturb",
        }) !== avatar ||
        document.activeElement !== avatar ||
        draft.value !== original
      )
        throw Error(
          "The signed DND change lost the account focus or original draft",
        );
    },
    { container: host },
  );
}
