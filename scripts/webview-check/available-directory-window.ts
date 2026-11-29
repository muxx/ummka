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
  const directory = await ui.findByRole("button", { name: "Directory" });
  click(directory);
  let catalog = within(await ui.findByRole("main", { name: "Directory" }));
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
  async function chooseResult() {
    if (isAndroid) await press(`directory-tap-result&case=${point(result)}`);
    else click(result);
    const dialog = await catalog.findByRole<HTMLDialogElement>("dialog", {
      name: "Join channel?",
    });
    const details = within(dialog);
    details.getByText("Upcoming releases", { exact: false });
    details.getByText("Release announcements", { exact: false });
    if (!isAndroid) details.getByRole("button", { name: "Cancel" }).focus();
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
    const viewport = window.visualViewport;
    const restingHeight = viewport?.height;
    if (isAndroid) {
      // Focus moves off the editor when the join dialog opens. Android may
      // hide the IME at that point, so exercise its Back while editing.
      await press(`directory-ime-back&case=${point(filter)}`);
      if (
        !ui.queryByRole("main", { name: "Directory" }) ||
        document.activeElement !== filter ||
        filter.value !== "#release"
      )
        throw Error("Keyboard Back changed the Directory, focus or search");
      await waitFor(() => {
        if (viewport?.height !== restingHeight)
          throw Error(
            "The Directory viewport did not return after keyboard Back",
          );
      });
    }
    await chooseResult();
    await press("back-directory-dialog");
    await restored();
    if (isAndroid) {
      await press(`directory-handoff-back&case=${point(filter)}`);
      await waitFor(() => {
        const directoryOpen = Boolean(
          ui.queryByRole("main", { name: "Directory" }),
        );
        const launcherFocused = document.activeElement === directory;
        // The native driver has already verified that the IME is hidden.
        // Once Directory closes, Android may lay out the channel differently.
        if (directoryOpen || !launcherFocused)
          throw Error(
            `Back after the IME handoff did not return to the Directory launcher (open=${directoryOpen}, launcherFocused=${launcherFocused}, filterFocused=${document.activeElement === filter}, viewport=${viewport?.height}, resting=${restingHeight})`,
          );
      });
      click(directory);
      catalog = within(await ui.findByRole("main", { name: "Directory" }));
      if (
        catalog.getByRole<HTMLInputElement>("searchbox", {
          name: "Find a channel",
        }).value !== "#release"
      )
        throw Error("Reopening Directory lost its search");
    }
  } finally {
    await control.close();
  }
  click(await catalog.findByRole("button", { name: "Release Notes" }));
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
