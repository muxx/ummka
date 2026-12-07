import { fireEvent, waitFor, within } from "@testing-library/dom";
import { flushSync } from "react-dom";
import { isAndroid } from "../../src/build-platform.ts";
import { openNativeRestConnection } from "../../src/mattermost/native-rest.ts";

async function nativeInput(
  port: string,
  step:
    | "account-notifications-start"
    | "account-notifications-finish"
    | "own-profile-start"
    | "own-profile-finish"
    | "own-profile-ime"
    | "own-profile-ime-back"
    | "own-profile-dialog-back",
  target?: HTMLElement,
) {
  const query = new URLSearchParams({ step });
  if (target) {
    const rect = target.getBoundingClientRect();
    const pixel = (position: number) => Math.round(position * devicePixelRatio);
    query.set(
      "case",
      `${pixel(rect.x + rect.width / 2)},${pixel(rect.y + rect.height / 2)}`,
    );
  }
  const connection = await openNativeRestConnection(
    `https://127.0.0.1:${port}`,
  );
  try {
    const response = await connection.fetchApi(
      `${connection.basePath}/api/v4/system/ping?${query}`,
    );
    if (response.status !== 204)
      throw Error(`Native profile input failed at ${step}`);
  } finally {
    await connection.close();
  }
}

function checkMobileHeading(surface: ReturnType<typeof within>, size: 32 | 44) {
  if (!isAndroid) return;
  for (const name of ["Back", "Close"]) {
    const button = surface.getByRole("button", { name });
    const { width, height, left, right, top, bottom } =
      button.getBoundingClientRect();
    const inset = size === 32 ? -5 : 1;
    const corners = [
      [left + inset, top + inset],
      [right - inset, top + inset],
      [left + inset, bottom - inset],
      [right - inset, bottom - inset],
    ] as const;
    if (
      width !== size ||
      height !== size ||
      corners.some(
        ([x, y]) =>
          document.elementFromPoint(x, y)?.closest("button") !== button,
      )
    ) {
      throw Error(`Own profile ${name} has no 44px mobile touch target`);
    }
  }
}

export async function checkOwnProfileEditor(
  host: HTMLElement,
  channelDraft: HTMLTextAreaElement,
  controlPort: string,
) {
  const ui = within(host);
  const avatar = await ui.findByRole("button", { name: "Account" });
  const original = channelDraft.value;
  await nativeInput(controlPort, "own-profile-start");
  const click = (node: HTMLElement) => flushSync(() => fireEvent.click(node));
  const enter = (node: HTMLInputElement, value: string) =>
    flushSync(() => fireEvent.input(node, { target: { value } }));
  click(avatar);
  click(await ui.findByRole("button", { name: "My profile" }));
  const card = async () =>
    within(await ui.findByRole("dialog", { name: "My profile" }));
  checkMobileHeading(await card(), 44);
  const openEditor = async () => {
    click((await card()).getByRole("button", { name: "Edit profile" }));
    const dialog = await ui.findByRole<HTMLDialogElement>("dialog", {
      name: "Edit profile",
    });
    const form = within(dialog);
    checkMobileHeading(form, 32);
    const field = (name: string) =>
      form.getByRole<HTMLInputElement>("textbox", { name });
    await waitFor(() => {
      if (field("Last name").readOnly || !form.queryByText("@fixture-author")) {
        throw Error(
          "The signed own profile has not confirmed its permissions and login",
        );
      }
    });
    return { dialog, form, field };
  };
  const first = await openEditor();
  enter(first.field("Nickname"), "Trail");
  const submit = first.form.getByRole("button", { name: "Save" });
  click(submit);
  click(submit);
  await (await card()).findByText("Profile saved");
  await waitFor(async () => {
    if (
      document.activeElement !==
      (await card()).getByRole("button", { name: "Edit profile" })
    )
      throw Error(
        "The profile card did not regain focus after the confirmed write",
      );
  });

  const second = await openEditor();
  if (second.field("Nickname").value !== "Trail")
    throw Error("The profile reopened without its signed nickname");
  enter(second.field("Last name"), "Lake");
  enter(second.field("Position"), "");
  click(second.form.getByRole("button", { name: "Save" }));
  await second.form.findByText(
    "We couldn’t confirm whether the profile was saved",
  );
  const check = await waitFor(() => {
    const button = second.form.getByRole<HTMLButtonElement>("button", {
      name: "Check",
    });
    if (button.disabled || button.getAttribute("aria-disabled") === "true")
      throw Error("The profile result check is still disabled");
    return button;
  });
  click(check);
  click(check);
  await waitFor(
    () => {
      if (second.dialog.isConnected)
        throw Error(
          `The profile editor did not return after checking the lost response: ${second.form.queryByRole("alert")?.textContent ?? second.form.getByRole("status").textContent}`,
        );
    },
    { onTimeout: (error) => error },
  );
  await (await card()).findByText("Irina Lake");
  const third = await openEditor();
  const last = third.field("Last name");
  if (third.field("Position").value !== "")
    throw Error("The explicit clear was lost on profile reopen");
  enter(last, "Kept draft");
  click(third.form.getByRole("button", { name: "Save" }));
  await third.form.findByText(
    "This field is managed by your sign-in provider. On the server now: “Lake”",
  );
  if (last.value !== "Kept draft" || document.activeElement !== last)
    throw Error(
      "A confirmed field refusal lost the text or chose the wrong field",
    );

  if (isAndroid) {
    const viewport = window.visualViewport;
    if (!viewport) throw Error("Missing Android visual viewport");
    const safeHeight = viewport.height;
    third.form
      .getByRole("button", { name: "Save" })
      .focus({ preventScroll: true });
    await nativeInput(controlPort, "own-profile-ime", last);
    await waitFor(() => {
      const save = third.form
        .getByRole("button", { name: "Save" })
        .getBoundingClientRect();
      if (
        document.activeElement !== last ||
        viewport.height >= safeHeight - 40 ||
        save.bottom > viewport.offsetTop + viewport.height + 1
      ) {
        throw Error(
          `Own profile lost its focused field or footer above Android IME (viewport ${viewport.height}/${safeHeight}, footer ${save.bottom})`,
        );
      }
    });
    await nativeInput(controlPort, "own-profile-ime-back");
    if (!third.dialog.open || last.value !== "Kept draft")
      throw Error("The first Android Back must only close the keyboard");
  }
  last.focus();
  last.setSelectionRange(0, 4);
  await nativeInput(controlPort, "own-profile-dialog-back");
  const discard = within(
    await ui.findByRole("dialog", { name: "Discard profile changes?" }),
  );
  if (
    isAndroid &&
    (!third.dialog.open ||
      third.dialog.dataset.presentation !== "screen" ||
      discard.getByRole("button", { name: "Keep editing" }).closest("dialog")
        ?.dataset.presentation !== "alert")
  )
    throw Error("Profile discard must open as a compact confirmation");
  const keep = discard.getByRole("button", { name: "Keep editing" });
  if (document.activeElement !== keep)
    throw Error("Discard profile changes did not focus the safe action");
  click(keep);
  if (
    document.activeElement !== last ||
    last.selectionStart !== 0 ||
    last.selectionEnd !== 4
  )
    throw Error("Returning from profile discard lost the field's selection");
  click(third.form.getByRole("button", { name: "Cancel" }));
  click(discard.getByRole("button", { name: "Discard changes" }));
  click((await card()).getByRole("button", { name: "Back" }));
  const mine = await ui.findByRole("button", { name: "My profile" });
  if (document.activeElement !== mine)
    throw Error("Back did not restore the account's profile action");
  const accountMenu = within(await ui.findByRole("dialog"));
  click(accountMenu.getByRole("button", { name: "Close account menu" }));
  if (
    document.activeElement !== avatar ||
    channelDraft.value !== original ||
    ui.getByRole("textbox", { name: "Message #Town Square…" }) !== channelDraft
  )
    throw Error(
      "Closing the profile changed the current channel draft or avatar focus",
    );
  await nativeInput(controlPort, "own-profile-finish");
}

export async function checkAccountNotifications(
  host: HTMLElement,
  draft: HTMLTextAreaElement,
  port: string,
) {
  const ui = within(host);
  const original = draft.value;
  const gear = ui.getByRole("button", { name: "Settings" });
  const click = (node: HTMLElement) => flushSync(() => fireEvent.click(node));
  const open = async () => {
    click(gear);
    const panel = within(await ui.findByRole("dialog", { name: "Settings" }));
    const section = panel.queryByRole("button", { name: /^Notifications/ });
    if (section) click(section);
    return panel;
  };
  await nativeInput(port, "account-notifications-start");
  const panel = await open();
  click(await panel.findByRole("button", { name: "Sound Bing" }));
  click(await within(document.body).findByRole("option", { name: "Ripple" }));
  await panel.findByText("Saved “Sound”.");
  click(panel.getByRole("button", { name: "Close" }));
  const reopened = await open();
  await waitFor(() => {
    const sound = reopened.getByRole<HTMLButtonElement>("button", {
      name: "Sound Ripple",
    });
    if (sound.disabled || sound.getAttribute("aria-disabled") === "true")
      throw Error(
        "The reopened notification form has not confirmed the saved sound",
      );
  });
  click(reopened.getByRole("button", { name: "Close" }));
  if (document.activeElement !== gear || draft.value !== original)
    throw Error("Notification settings changed the draft or lost gear focus");
  await nativeInput(port, "account-notifications-finish");
}
