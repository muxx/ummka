import { fireEvent, waitFor, within } from "@testing-library/dom";
import { flushSync } from "react-dom";
import { isAndroid } from "../../src/build-platform.ts";
import { openNativeRestConnection } from "../../src/mattermost/native-rest.ts";
import { openChannelNavigation } from "./account-team-window.tsx";

export async function checkAvailableDirectoryWindow(
  host: HTMLElement,
  port: string,
) {
  const ui = within(host);
  const click = (el: HTMLElement) => flushSync(() => fireEvent.click(el));
  openChannelNavigation(host, "Channels");
  click(await ui.findByRole("button", { name: "Directory" }));
  const catalog = within(await ui.findByRole("main", { name: "Directory" }));
  catalog.getByText("Browser team", { exact: true });
  click(await catalog.findByRole("tab", { name: "Available" }));
  const potential = await catalog.findByRole("button", {
    name: "Release Notes",
  });
  const filter = catalog.getByRole<HTMLInputElement>("searchbox", {
    name: "Find a channel",
  });
  const field = filter.getBoundingClientRect();
  const frame = filter.parentElement?.getBoundingClientRect();
  if (
    !filter.parentElement?.querySelector("svg") ||
    field.width !== frame?.width ||
    field.height !== frame.height
  )
    throw Error("The full directory search field is not interactive");
  flushSync(() => fireEvent.input(filter, { target: { value: "#release" } }));
  await catalog.findByText("Searching…");
  const result = await catalog.findByRole("button", {
    name: "Release Notes",
  });
  const control = await openNativeRestConnection(`https://127.0.0.1:${port}`);
  async function press(step: string) {
    const response = await control.fetchApi(
      `${control.basePath}/api/v4/system/ping?step=${step}`,
    );
    if (response.status !== 204)
      throw Error(`The native driver did not accept ${step}`);
  }
  function point(element: HTMLElement) {
    const { left, top, width, height } = element.getBoundingClientRect();
    const x = Math.round((left + width / 2) * devicePixelRatio);
    const y = Math.round((top + height / 2) * devicePixelRatio);
    return `${x},${y}`;
  }
  async function chooseResult(rapid = false) {
    if (isAndroid) {
      const step = rapid ? "directory-rapid-tap" : "directory-tap-result";
      await press(`${step}&case=${point(result)}`);
    } else click(result);
    const dialog = await catalog.findByRole<HTMLDialogElement>("dialog", {
      name: "Join channel?",
    });
    const details = within(dialog);
    details.getByText("Upcoming releases", { exact: false });
    details.getByText("Release announcements", { exact: false });
    if (!isAndroid) details.getByRole("button", { name: "Cancel" }).focus();
    return dialog;
  }
  function restored() {
    return waitFor(() => {
      if (
        catalog.queryByRole("dialog") ||
        document.activeElement !== result ||
        filter.value !== "#release"
      )
        throw Error("Directory Back did not restore the row and search");
    });
  }
  try {
    if (isAndroid) {
      const viewport = window.visualViewport;
      const restingHeight = viewport?.height;
      await press(`directory-show-ime&case=${point(filter)}`);
      const dialog = await chooseResult();
      const focused = document.activeElement;
      await press("directory-ime-back");
      if (
        !dialog.open ||
        document.activeElement !== focused ||
        filter.value !== "#release"
      )
        throw Error(
          "Keyboard Back changed the Directory dialog, focus or search",
        );
      await waitFor(() => {
        if (viewport?.height !== restingHeight)
          throw Error(
            "The Directory viewport did not return after keyboard Back",
          );
      });
      await press("directory-dialog-after-ime");
      await restored();
    }
    await chooseResult();
    await press("back-directory-dialog");
    await restored();
    if (isAndroid) {
      await press(`directory-rapid-show&case=${point(filter)}`);
      await chooseResult(true);
      await press("directory-rapid-back");
      await restored();
    }
  } finally {
    await control.close();
  }
  click(result);
  click(
    within(await catalog.findByRole("dialog")).getByRole("button", {
      name: "Join",
    }),
  );
  const joined = await ui.findByRole(
    "main",
    { name: "Release Notes" },
    { timeout: 10000 },
  );
  await within(joined).findByText(
    "Welcome to Release Notes",
    {},
    { timeout: 10000 },
  );
  if (potential.isConnected || ui.queryByRole("dialog"))
    throw Error("Joined channel is not open");
}
