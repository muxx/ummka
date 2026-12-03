import { invoke } from "@tauri-apps/api/core";
import { fireEvent, waitFor, within } from "@testing-library/dom";
import { flushSync } from "react-dom";
import { isAndroid } from "../../src/build-platform.ts";
import {
  openAccountRestConnection,
  openNativeRestConnection,
} from "../../src/mattermost/native-rest.ts";
import { openChannelNavigation } from "./account-team-window.tsx";

export async function checkAvailableDirectoryWindow(
  host: HTMLElement,
  port: string,
  server: string,
) {
  const account = await openAccountRestConnection(server, "f".repeat(26));
  try {
    await checkDirectoryForAccount(host, port, account);
  } finally {
    await account.close();
  }
}

async function checkDirectoryForAccount(
  host: HTMLElement,
  port: string,
  account: Awaited<ReturnType<typeof openAccountRestConnection>>,
) {
  // This server remembers a public channel the user previously left.
  // Only applying the new directory join to this team reopens its editor.
  const teamId = "Team0123456789012345678901",
    channelId = "z".repeat(26),
    rid = account.rid;
  const sidebar = await account.readTeamSidebar(teamId);
  const template = sidebar?.data.channels[0];
  if (!sidebar || !template)
    throw Error("Missing signed directory membership fixture");
  const load = await invoke<number>("begin_sidebar_load", { rid, teamId });
  if (
    !(await invoke<boolean>("store_team_sidebar", {
      rid,
      load,
      data: {
        ...sidebar.data,
        channels: [
          ...sidebar.data.channels,
          { ...template, id: channelId, kind: "O" },
        ],
      },
    }))
  )
    throw Error(
      "The directory fixture could not publish its earlier membership",
    );
  const receipt = await invoke<number | null>(
    "begin_channel_membership_change",
    { rid, teamId, channelId, change: "leave" },
  );
  if (receipt === null)
    throw Error(
      "The directory fixture did not recognize its earlier membership",
    );
  try {
    if (
      !(await invoke<boolean>("apply_channel_membership_change", {
        rid,
        receipt,
      }))
    )
      throw Error("The directory fixture did not depart");
  } finally {
    await invoke("release_channel_membership_change", { rid, receipt });
  }
  const before = await account.readDraft({ channelId });
  if (
    (
      await account.saveDraft({
        channelId,
        expectedRevision: before.revision,
        message: "must be refused before rejoin",
      })
    ).kind !== "conflict"
  )
    throw Error(
      "The departed directory channel accepted changes before joining",
    );
  const ui = within(host);
  const click = (el: HTMLElement) => flushSync(() => fireEvent.click(el));
  openChannelNavigation(host, "Channels");
  const directory = await ui.findByRole("button", { name: /^Team menu,/ });
  click(directory);
  click(ui.getByRole("button", { name: "Channel directory" }));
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
    if (isAndroid) {
      const body = details.getByRole("region", { name: "Join channel?" });
      const action = details.getByRole("button", { name: "Join" });
      const bounds = dialog.getBoundingClientRect();
      const button = action.getBoundingClientRect();
      if (
        dialog.dataset.presentation !== "task" ||
        document.activeElement !== body ||
        Math.abs(bounds.bottom - innerHeight) > 1 ||
        button.height < 44 ||
        body.getBoundingClientRect().bottom > button.top
      )
        throw Error(
          `Join did not use the Android task sheet (dialog=${bounds.toJSON().bottom}, window=${innerHeight}, action=${button.height}, focus=${document.activeElement?.className})`,
        );
    } else {
      if (dialog.dataset.presentation)
        throw Error("Desktop Join received a mobile presentation");
      details.getByRole("button", { name: "Cancel" }).focus();
    }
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
  const viewport = window.visualViewport;
  const restingHeight = viewport?.height;
  function directoryState() {
    const current = ui.queryByRole("main", { name: "Directory" });
    const pane = current && within(current);
    const search = pane?.queryByRole<HTMLInputElement>("searchbox");
    const row = pane?.queryByRole("button", { name: "Release Notes" });
    const purpose = document.getElementById(
      row?.getAttribute("aria-describedby") ?? "",
    )?.textContent;
    return {
      open: Boolean(current),
      available: pane
        ?.queryByRole("tab", { name: "Available" })
        ?.getAttribute("aria-selected"),
      queryRetained: search?.value === "#release",
      filterDisabled: search?.disabled,
      focus:
        document.activeElement === search
          ? "filter"
          : document.activeElement === row
            ? "row"
            : document.activeElement === directory
              ? "launcher"
              : "other",
      row: !row
        ? "absent"
        : purpose === "Release announcements"
          ? "previous"
          : purpose === "Updated release announcements"
            ? "renewed"
            : "unexpected",
      status: current?.querySelector(".panel-state")?.classList[1],
      online: navigator.onLine,
      viewport: [restingHeight, viewport?.height],
    };
  }
  let reopened: ReturnType<typeof directoryState> | undefined;
  try {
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
      click(ui.getByRole("button", { name: "Channel directory" }));
      catalog = within(await ui.findByRole("main", { name: "Directory" }));
      if (
        catalog.getByRole<HTMLInputElement>("searchbox", {
          name: "Find a channel",
        }).value !== "#release"
      )
        throw Error("Reopening Directory lost its search");
      reopened = directoryState();
    }
  } finally {
    await control.close();
  }
  // Android reopened the Directory. Wait for its new result before a join
  // can close the panel and cancel the renewed request.
  const refreshed = await catalog
    .findByRole("button", {
      name: "Release Notes",
      description: isAndroid
        ? "Updated release announcements"
        : "Release announcements",
    })
    .catch((error: unknown) => {
      if (!isAndroid) throw error;
      throw Error(
        `Directory did not show the renewed result after Back: ${JSON.stringify({ reopened, current: directoryState() })}`,
        { cause: error },
      );
    });
  click(refreshed);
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
  const current = await account.readDraft({ channelId });
  const saved = await account.saveDraft({
    channelId,
    expectedRevision: current.revision,
    message: "new draft after confirmed directory rejoin",
  });
  if (saved.kind !== "saved")
    throw Error(
      "Joining from the directory did not restore local history for its team",
    );
  if (potential.isConnected || ui.queryByRole("dialog"))
    throw Error("Joined channel is not open");
}
