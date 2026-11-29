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
  try {
    if (isAndroid) {
      // Android may keep the IME visible when a dialog takes focus. Start the
      // dialog Back check after a real keyboard Back in the focused field.
      const rect = filter.getBoundingClientRect();
      const x = Math.round((rect.left + rect.width / 2) * devicePixelRatio);
      const y = Math.round((rect.top + rect.height / 2) * devicePixelRatio);
      const keyboard = await control.fetchApi(
        `${control.basePath}/api/v4/system/ping?step=directory-ime-back&case=${x},${y}`,
      );
      if (
        keyboard.status !== 204 ||
        document.activeElement !== filter ||
        !filter.isConnected ||
        filter.value !== "#release"
      )
        throw Error(
          "Directory keyboard Back did not preserve the focused query",
        );
    }
    click(result);
    const details = within(
      await catalog.findByRole("dialog", { name: "Join channel?" }),
    );
    details.getByText("Upcoming releases", { exact: false });
    details.getByText("Release announcements", { exact: false });
    details.getByRole("button", { name: "Cancel" }).focus();
    const response = await control.fetchApi(
      `${control.basePath}/api/v4/system/ping?step=back-directory-dialog`,
    );
    if (response.status !== 204)
      throw Error("The native driver did not accept directory Back");
  } finally {
    await control.close();
  }
  await waitFor(() => {
    if (
      catalog.queryByRole("dialog") ||
      document.activeElement !== result ||
      filter.value !== "#release"
    )
      throw Error("Directory Back did not restore the row and search");
  });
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
