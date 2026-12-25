import { mount } from "./workspace-thread-mount.test-utils.tsx";

// Install the native mocks before importing Tauri.

import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { Configuration } from "../../vendor/mattermost/index.js";
import { accountPresence } from "../mattermost/account-presence.ts";
import { channelProfile } from "../mattermost/channel-profiles.ts";
import { userId } from "./workspace-thread.test-utils.ts";

function presenceFixture(initial: string, enabled = true, owner = userId) {
  let serverStatus = initial;
  let deadline = 0;
  let readError = 0;
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  const reads: unknown[] = [];
  const writes: {
    body: { user_id: string; status: string; dnd_end_time?: number };
    signal: AbortSignal;
    reply(status?: number): void;
  }[] = [];
  const wire = (status: string) => ({
    user_id: owner,
    status,
    manual: status !== "online",
    last_activity_at: 150,
    dnd_end_time: 0,
  });
  const observer = accountPresence(
    new Configuration({
      basePath: "https://account.example.test/mm",
      fetchApi: async (url, init) => {
        const body = JSON.parse(String(init?.body));
        if (init?.method === "POST") {
          expect(new URL(String(url)).pathname).toBe(
            "/mm/api/v4/users/status/ids",
          );
          reads.push(body);
          if (readError) return Response.json({}, { status: readError });
          return Response.json(
            serverStatus === "unknown"
              ? []
              : [
                  {
                    ...wire(
                      serverStatus === "invisible" ? "offline" : serverStatus,
                    ),
                    manual:
                      serverStatus !== "online" && serverStatus !== "offline",
                    dnd_end_time: deadline,
                  },
                ],
          );
        }
        expect(init?.method).toBe("PUT");
        expect(new URL(String(url)).pathname).toBe(
          `/mm/api/v4/users/${owner}/status`,
        );
        return new Promise((resolve) =>
          writes.push({
            body,
            signal: init?.signal as AbortSignal,
            reply: (code = 200) =>
              resolve(
                Response.json(
                  code === 200 ? wire(body.status) : { message: "denied" },
                  { status: code },
                ),
              ),
          }),
        );
      },
    }),
    owner,
  );
  const workspace = mount(true, true, {
    directProfile: channelProfile({
      id: owner,
      username: "alex",
      firstName: "Alex",
    }),
    viewer: owner,
    presence: observer,
    presenceEnabled: enabled,
  });
  return {
    reads,
    writes,
    workspace,
    replyToRead(status: string, deadlineSeconds = 0, failure = 0) {
      serverStatus = status;
      deadline = deadlineSeconds;
      readError = failure;
    },
    readStatus(value: string) {
      serverStatus = value;
      observer.setActive(false);
      observer.setActive(true);
    },
  };
}
async function openPresence(label: string) {
  const owner = await screen.findByRole("button", {
    name: "Account",
    description: label,
  });
  fireEvent.click(owner);
  const menu = within(await screen.findByRole("dialog"));
  fireEvent.click(menu.getByRole("button", { name: "Status " + label }));
  return {
    owner,
    choices: within(await screen.findByRole("dialog", { name: "Status" })),
  };
}
test("choosing own presence with the keyboard keeps the channel draft and returns focus only after a successful save", async () => {
  const fixture = presenceFixture("online");
  const draft = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Message #General…",
  });
  fireEvent.change(draft, { target: { value: "Draft before menu" } });
  const { owner, choices } = await openPresence("Online");
  expect(
    choices
      .getByRole("button", { name: "Online", current: true })
      .querySelector('.presence-mark[data-presence="online"]'),
  ).toBeTruthy();
  expect(
    choices.getByRole("button", {
      name: "Invisible",
      description: "Appear offline to others",
    }),
  ).toBeTruthy();
  expect(
    choices.getByRole("button", {
      name: "Do not disturb",
      description: "Pause notifications",
    }),
  ).toBeTruthy();
  const away = choices.getByRole("button", { name: "Away" });
  away.focus();
  await userEvent.setup().keyboard("{Enter}");
  await waitFor(() => expect(fixture.writes).toHaveLength(1));
  expect(fixture.reads).toEqual([[userId]]);
  expect(fixture.writes[0].body).toEqual({ user_id: userId, status: "away" });
  expect(owner.dataset.tooltip).toContain("Online");
  expect(choices.getByRole("status").textContent).toContain("Updating");
  expect(choices.getByRole("status").classList.contains("form-progress")).toBe(
    true,
  );
  expect(away.getAttribute("aria-busy")).toBe("true");
  expect(
    choices.getByRole("button", { name: "Online" }).hasAttribute("aria-busy"),
  ).toBe(false);
  fireEvent.click(away);
  expect(fixture.writes).toHaveLength(1);
  await act(async () => fixture.writes[0].reply(403));
  expect(await choices.findByRole("alert")).toBeTruthy();
  expect(owner.dataset.tooltip).toContain("Online");
  const priorError = choices.getByRole("alert");
  fireEvent.click(away);
  await waitFor(() => expect(fixture.writes).toHaveLength(2));
  expect(choices.getByRole("alert")).toBe(priorError);
  expect(
    choices.getByText("Updating status…").classList.contains("form-progress"),
  ).toBe(true);
  await act(async () => fixture.writes[1].reply(403));
  const nextError = choices.getByRole("alert");
  expect(nextError).not.toBe(priorError);
  expect(nextError.textContent).toBe(priorError.textContent);
  fireEvent.click(away);
  await waitFor(() => expect(fixture.writes).toHaveLength(3));
  await act(async () => fixture.writes[2].reply());
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(
    screen.getByRole("button", { name: "Account", description: "Away" }),
  ).toBe(owner);
  expect(document.activeElement).toBe(owner);
  expect(screen.getByRole("textbox", { name: "Message #General…" })).toBe(
    draft,
  );
  expect(draft.value).toBe("Draft before menu");
});
test.each([30, 60, 120, -1, 0])(
  "DND duration %i is sent in Unix seconds only after explicit application",
  async (minutes) => {
    const { writes } = presenceFixture("away");
    const { choices } = await openPresence("Away");
    fireEvent.click(choices.getByRole("button", { name: "Do not disturb" }));
    const form = within(
      await screen.findByRole("dialog", { name: "Do not disturb" }),
    );
    expect(document.activeElement).toBe(
      form.getByRole("button", { name: "1 hour" }),
    );
    const label = [
      "30 minutes",
      "1 hour",
      "2 hours",
      "Until tomorrow",
      "Until I turn it off",
    ][[30, 60, 120, -1, 0].indexOf(minutes)];
    expect(writes).toHaveLength(0);
    const earliest = Math.floor(Date.now() / 1000);
    fireEvent.click(form.getByRole("button", { name: label }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0].body.status).toBe("dnd");
    const seconds = writes[0].body.dnd_end_time;
    if (minutes === 0) expect(seconds).toBe(0);
    else if (minutes === -1) {
      const morning = new Date(earliest * 1000);
      morning.setDate(morning.getDate() + 1);
      morning.setHours(9, 0, 0, 0);
      expect(seconds).toBe(morning.getTime() / 1000);
    } else {
      expect(seconds).toBeGreaterThanOrEqual(earliest + minutes * 60);
      expect(seconds).toBeLessThanOrEqual(
        Math.floor(Date.now() / 1000) + minutes * 60,
      );
    }
    await act(async () => writes[0].reply());
    expect(
      screen.getByRole("button", {
        name: "Account",
        description: "Do not disturb",
      }),
    ).toBeTruthy();
  },
);
test("cancelling the duration and status dialogs restores each invoking control", async () => {
  const { writes } = presenceFixture("away");
  const { choices } = await openPresence("Away");
  expect(document.activeElement).toBe(
    choices.getByRole("button", { name: "Away" }),
  );
  fireEvent.click(choices.getByRole("button", { name: "Do not disturb" }));
  const form = await screen.findByRole("dialog", { name: "Do not disturb" });
  const duration = within(form).getByRole("button", { name: "1 hour" });
  fireEvent.keyDown(duration, { key: "End" });
  expect(document.activeElement).toBe(
    within(form).getByRole("button", { name: "Until I turn it off" }),
  );
  const cancel = () => new Event("cancel", { cancelable: true });
  fireEvent(form, cancel());
  expect(document.activeElement).toBe(
    choices.getByRole("button", { name: "Do not disturb" }),
  );
  fireEvent(await screen.findByRole("dialog", { name: "Status" }), cancel());
  const account = within(await screen.findByRole("dialog"));
  expect(document.activeElement).toBe(
    account.getByRole("button", { name: "Status Away" }),
  );
  expect(writes).toHaveLength(0);
});

test("reconnecting in the duration menu requires explicitly choosing a duration", async () => {
  const { writes, workspace } = presenceFixture("away");
  const { choices } = await openPresence("Away");
  fireEvent.click(choices.getByRole("button", { name: "Do not disturb" }));
  const form = within(
    await screen.findByRole("dialog", { name: "Do not disturb" }),
  );
  const apply = form.getByRole("button", { name: "2 hours" });
  apply.focus();
  workspace.setOnline(false);
  expect(apply.getAttribute("aria-disabled")).toBe("true");
  expect(form.getByRole("status").textContent).toMatch(/You’re offline/u);
  fireEvent.click(apply);
  expect(writes).toHaveLength(0);
  workspace.setOnline(true);
  await waitFor(() => expect(apply.hasAttribute("aria-disabled")).toBe(false));
  expect(writes).toHaveLength(0);
  fireEvent.click(apply);
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0].body.status).toBe("dnd");
  await act(async () => writes[0].reply());
});

test("leaving Out of Office explicitly confirms the automatic reply change, and going offline aborts a pending request", async () => {
  const { writes, workspace } = presenceFixture("ooo");
  const { owner, choices } = await openPresence("Out of office");
  fireEvent.click(choices.getByRole("button", { name: "Invisible" }));
  let consent = within(
    await screen.findByRole("dialog", { name: "Turn off automatic replies?" }),
  );
  expect(consent.getByText(/Your status is Out of office/u)).toBeTruthy();
  expect(document.activeElement).toBe(
    consent.getByRole("button", { name: "Keep Out of Office" }),
  );
  fireEvent.click(consent.getByRole("button", { name: "Keep Out of Office" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(owner);
  expect(writes).toHaveLength(0);
  const reopened = await openPresence("Out of office");
  fireEvent.click(reopened.choices.getByRole("button", { name: "Invisible" }));
  consent = within(
    await screen.findByRole("dialog", { name: "Turn off automatic replies?" }),
  );
  const confirm = consent.getByRole("button", {
    name: "Change to “Invisible”",
  });
  fireEvent.click(confirm);
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(document.activeElement).toBe(confirm);
  expect(
    consent.getByRole<HTMLButtonElement>("button", { name: "Back" }).disabled,
  ).toBe(true);
  fireEvent(
    screen.getByRole("dialog"),
    new Event("cancel", { cancelable: true }),
  );
  expect(screen.getByRole("dialog")).toBeTruthy();
  expect(writes[0].body).toEqual({ user_id: userId, status: "offline" });
  workspace.setOnline(false);
  expect(writes[0].signal.aborted).toBe(true);
  await act(async () => writes[0].reply());
  expect(owner.hasAttribute("aria-describedby")).toBe(false);
  expect(screen.queryByText("Updating status…")).toBeNull();
  expect(consent.getByText(/You’re offline/u)).toBeTruthy();
});
test("a disabled server does not expose presence actions or fetch its user's status", async () => {
  const { reads, writes } = presenceFixture("online", false);
  fireEvent.click(await screen.findByRole("button", { name: "Account" }));
  const menu = within(await screen.findByRole("dialog"));
  expect(menu.queryByRole("button", { name: /Presence|Online/ })).toBeNull();
  expect(reads).toHaveLength(0);
  expect(writes).toHaveLength(0);
});

test("switching account windows cancels the request and keeps a late acknowledgement out of the new header", async () => {
  const previous = presenceFixture("online");
  const { choices } = await openPresence("Online");
  fireEvent.click(choices.getByRole("button", { name: "Away" }));
  await waitFor(() => expect(previous.writes).toHaveLength(1));
  previous.workspace.replaceRid(2);
  expect(previous.writes[0].signal.aborted).toBe(true);
  cleanup();
  const next = presenceFixture("dnd", true, "z".repeat(26));
  await screen.findByRole("button", {
    name: "Account",
    description: "Do not disturb",
  });
  await act(async () => previous.writes[0].reply());
  expect(
    screen.getByRole("button", {
      name: "Account",
      description: "Do not disturb",
    }),
  ).toBeTruthy();
  expect(next.writes).toHaveLength(0);
  expect(next.reads).toEqual([["z".repeat(26)]]);
});

test("an offline user and an unavailable status keep their distinct account actions", async () => {
  const offline = presenceFixture("offline");
  const { choices } = await openPresence("Offline");
  expect(
    choices
      .getByRole("button", { name: "Invisible" })
      .hasAttribute("aria-current"),
  ).toBe(false);
  expect(offline.writes).toHaveLength(0);

  cleanup();
  const unknown = presenceFixture("unknown");
  const account = await screen.findByRole("button", { name: "Account" });
  fireEvent.click(account);
  const menu = within(await screen.findByRole("dialog"));
  fireEvent.click(menu.getByRole("button", { name: /^Status/ }));
  expect(
    screen
      .getByRole("button", { name: "Online" })
      .getAttribute("aria-disabled"),
  ).toBe("true");
  expect(unknown.writes).toHaveLength(0);
});

test("the status menu stays usable for an unrepresentable DND deadline", async () => {
  const fixture = presenceFixture("away");
  const { choices } = await openPresence("Away");
  fixture.replyToRead("dnd", Number.MAX_SAFE_INTEGER);
  await act(async () => fixture.readStatus("dnd"));
  expect(
    choices.getByRole("button", {
      name: "Do not disturb",
      current: true,
      description: "Pause notifications",
    }),
  ).toBeTruthy();
  fireEvent.click(choices.getByRole("button", { name: "Online" }));
  await waitFor(() => expect(fixture.writes).toHaveLength(1));
  await act(async () => fixture.writes[0].reply());
});
test("Out of Office is marked as current in the Status menu", async () => {
  presenceFixture("ooo");
  const { choices } = await openPresence("Out of office");
  const row = choices
    .getByText("Automatic replies are on")
    .closest("[aria-current=true]");
  expect(row?.textContent).toContain("Out of office");
  expect(choices.queryByRole("button", { name: "Out of office" })).toBeNull();
});
test("a remote presence change updates the default focus but respects the row the user reached", async () => {
  const fixture = presenceFixture("away");
  const { choices } = await openPresence("Away");
  const online = choices.getByRole("button", { name: "Online" });
  const invisible = choices.getByRole("button", { name: "Invisible" });
  await act(async () => fixture.readStatus("online"));
  expect(online.getAttribute("aria-current")).toBe("true");
  expect(document.activeElement).toBe(online);
  await userEvent.setup().keyboard("{End}");
  expect(document.activeElement).toBe(invisible);
  await act(async () => fixture.readStatus("dnd"));
  expect(
    choices
      .getByRole("button", { name: "Do not disturb" })
      .getAttribute("aria-current"),
  ).toBe("true");
  expect(document.activeElement).toBe(invisible);
  await act(async () => fixture.readStatus("invisible"));
  expect(invisible.getAttribute("aria-current")).toBe("true");
  expect(fixture.writes).toHaveLength(0);
});

test("returning to the initial presence row keeps that keyboard choice across a remote update", async () => {
  const fixture = presenceFixture("away");
  const { choices } = await openPresence("Away");
  const keyboard = userEvent.setup();
  await keyboard.keyboard("{End}{ArrowUp}{ArrowUp}");
  const away = choices.getByRole("button", { name: "Away" });
  expect(document.activeElement).toBe(away);
  await act(async () => fixture.readStatus("online"));
  expect(
    choices.getByRole("button", { name: "Online", current: true }),
  ).toBeTruthy();
  await keyboard.keyboard("{Enter}");
  await waitFor(() => expect(fixture.writes).toHaveLength(1));
  expect(fixture.writes[0].body).toEqual({ user_id: userId, status: "away" });
  await act(async () => fixture.writes[0].reply());
});

test("the open presence menu disables selection on a missing row and returns focus to the account heading", async () => {
  const fixture = presenceFixture("away");
  const { owner, choices } = await openPresence("Away");
  await act(async () => fixture.readStatus("unknown"));
  const away = choices.getByRole("button", { name: "Away" });
  expect(away.getAttribute("aria-disabled")).toBe("true");
  expect(choices.getByRole("status").textContent).toContain("unavailable");
  fireEvent.click(away);
  fireEvent.click(choices.getByRole("button", { name: "Back" }));
  const account = within(await screen.findByRole("dialog"));
  expect(document.activeElement).toBe(
    account.getByRole("button", { name: /^Status/ }),
  );
  expect(document.activeElement).not.toBe(owner);
  expect(fixture.writes).toHaveLength(0);
});

test("a suspended presence menu aborts its write, disables choices, and waits for fresh confirmation on return", async () => {
  const visibility = vi.spyOn(document, "visibilityState", "get");
  visibility.mockReturnValue("visible");
  try {
    const fixture = presenceFixture("online");
    const { owner, choices } = await openPresence("Online");
    const away = choices.getByRole("button", { name: "Away" });
    fireEvent.click(away);
    await waitFor(() => expect(fixture.writes).toHaveLength(1));
    visibility.mockReturnValue("hidden");
    fireEvent(document, new Event("visibilitychange"));
    expect(away.getAttribute("aria-disabled")).toBe("true");
    expect(fixture.writes[0].signal.aborted).toBe(true);
    fireEvent.click(away);
    await act(async () => fixture.writes[0].reply());
    expect(fixture.writes).toHaveLength(1);
    expect(owner.getAttribute("aria-describedby")).toBeNull();
    visibility.mockReturnValue("visible");
    fireEvent(document, new Event("visibilitychange"));
    await waitFor(() => expect(away.hasAttribute("aria-disabled")).toBe(false));
    expect(owner.dataset.tooltip).toContain("Online");
    expect(fixture.reads).toEqual([[userId], [userId]]);
  } finally {
    visibility.mockRestore();
  }
});

test("going back keeps the chosen duration, and keeping Out of Office closes the DND flow", async () => {
  const { writes } = presenceFixture("ooo");
  const { choices, owner } = await openPresence("Out of office");
  const dnd = choices.getByRole("button", { name: "Do not disturb" });
  fireEvent.click(dnd);
  fireEvent.click(screen.getByRole("button", { name: "2 hours" }));
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  const apply = screen.getByRole("button", { name: "2 hours" });
  expect(document.activeElement).toBe(apply);
  fireEvent.click(apply);
  fireEvent.click(screen.getByRole("button", { name: "Keep Out of Office" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(owner);
  expect(writes).toHaveLength(0);
});

test.each(["applied", "previous", "unknown", "different"])(
  "checking an unknown Out of Office reply reads the owner once (%s)",
  async (outcome) => {
    const fixture = presenceFixture("ooo");
    const { owner, choices } = await openPresence("Out of office");
    fireEvent.click(choices.getByRole("button", { name: "Online" }));
    const confirm = within(
      await screen.findByRole("dialog", {
        name: "Turn off automatic replies?",
      }),
    );
    fireEvent.click(
      confirm.getByRole("button", { name: "Change to “Online”" }),
    );
    await waitFor(() => expect(fixture.writes).toHaveLength(1));
    await act(async () => fixture.writes[0].reply(503));
    expect(confirm.getByRole("alert").textContent).toContain("unclear");
    fixture.replyToRead(
      outcome === "applied"
        ? "online"
        : outcome === "different"
          ? "away"
          : "ooo",
      0,
      outcome === "unknown" ? 503 : 0,
    );
    const warning = confirm.getByRole("alert");
    const announcement = confirm.getByRole("status");
    fireEvent.click(confirm.getByRole("button", { name: "Check" }));
    expect(confirm.getByRole("alert")).toBe(warning);
    expect(
      confirm.getByRole("status").closest('[aria-busy="true"]'),
    ).toBeNull();
    await waitFor(() => expect(fixture.reads).toEqual([[userId], [userId]]));
    expect(fixture.writes).toHaveLength(1);
    if (outcome === "applied") {
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(owner.dataset.tooltip).toContain("Online");
      expect(document.activeElement).toBe(owner);
      expect(
        screen.getByText("Status is “Online”. Automatic replies turned off."),
      ).toBeTruthy();
    } else if (outcome === "different") {
      await confirm.findByText(
        "Current status is “Away”. Automatic replies are off.",
      );
      expect(announcement.textContent).toContain("Away");
      expect(confirm.queryByText("Status did not change.")).toBeNull();
      expect(confirm.queryByRole("alert")).toBeNull();
    } else if (outcome === "previous") {
      await confirm.findByText("Your status is still “Out of office”.");
      expect(document.activeElement).toBe(
        confirm.getByRole("button", { name: "Change to “Online”" }),
      );
      expect(owner.dataset.tooltip).toContain("Out of office");
    } else {
      await waitFor(() => expect(confirm.getByRole("alert")).not.toBe(warning));
      expect(confirm.getByRole("alert").textContent).toContain("unclear");
      expect(document.activeElement).toBe(
        confirm.getByRole("button", { name: "Check" }),
      );
    }
  },
);

test("a second Out of Office refusal announces the result without hiding the first during retry", async () => {
  const fixture = presenceFixture("ooo");
  const { choices } = await openPresence("Out of office");
  fireEvent.click(choices.getByRole("button", { name: "Away" }));
  fireEvent.click(screen.getByRole("button", { name: "Change to “Away”" }));
  await waitFor(() => expect(fixture.writes).toHaveLength(1));
  await act(async () => fixture.writes[0].reply(403));
  const first = screen.getByRole("alert");
  const retry = screen.getByRole("button", { name: "Retry: change to “Away”" });
  fireEvent.click(retry);
  await waitFor(() => expect(fixture.writes).toHaveLength(2));
  expect(screen.getByRole("alert")).toBe(first);
  await act(async () => fixture.writes[1].reply(403));
  expect(screen.getByRole("alert")).not.toBe(first);
  expect(screen.getByRole("alert").textContent).toBe(first.textContent);
  expect(document.activeElement).toBe(retry);
});

test.each([403, 503])(
  "an observed Away status replaces the previous %s warning through a new write",
  async (code) => {
    const fixture = presenceFixture("ooo");
    const { choices } = await openPresence("Out of office");
    fireEvent.click(choices.getByRole("button", { name: "Online" }));
    const action = screen.getByRole("button", { name: "Change to “Online”" });
    fireEvent.click(action);
    await waitFor(() => expect(fixture.writes).toHaveLength(1));
    await act(async () => fixture.writes[0].reply(code));
    expect(screen.getByRole("alert")).toBeTruthy();
    await act(async () => fixture.readStatus("away"));
    const observed = await screen.findByText(
      "Current status is “Away”. Automatic replies are off.",
    );
    if (code === 503) {
      expect(screen.getByRole("button", { name: "Check" })).toBe(action);
      await act(async () => fireEvent.click(action));
      expect(fixture.writes).toHaveLength(1);
      expect(screen.queryByText("Status did not change.")).toBeNull();
      expect(screen.queryByRole("alert")).toBeNull();
    }
    fireEvent.click(action);
    await waitFor(() => expect(fixture.writes).toHaveLength(2));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(
      screen.getByText("Current status is “Away”. Automatic replies are off."),
    ).toBe(observed);
    expect(screen.getByRole("button", { name: "Change to “Online”" })).toBe(
      action,
    );
    expect(action.getAttribute("aria-busy")).toBe("true");
    expect(document.activeElement).toBe(action);
    await act(async () => fixture.writes[1].reply(code === 403 ? 403 : 200));
    if (code === 403)
      expect(screen.getByRole("alert").textContent).toContain(
        "Couldn’t change your status",
      );
    else expect(screen.queryByRole("dialog")).toBeNull();
  },
);

test.each([
  "an unchanged refresh",
  "a later Out of Office read",
  "a verified unchanged Away status",
  "a failed check",
  "an overlapping Out of Office read",
  "a verified return to Out of Office",
  "a poll after Check",
  "a refusal following an Out of Office poll",
])("an uncertain change from Away stays read-only after %s", async (event) => {
  const fixture = presenceFixture("ooo");
  const { choices } = await openPresence("Out of office");
  fireEvent.click(choices.getByRole("button", { name: "Online" }));
  const action = screen.getByRole("button", { name: "Change to “Online”" });
  fireEvent.click(action);
  await waitFor(() => expect(fixture.writes).toHaveLength(1));
  await act(async () => fixture.writes[0].reply(403));
  await act(async () => fixture.readStatus("away"));
  const away = "Current status is “Away”. Automatic replies are off.";
  await screen.findByText(away);
  fireEvent.click(action);
  await waitFor(() => expect(fixture.writes).toHaveLength(2));
  if (event === "a refusal following an Out of Office poll") {
    await act(async () => fixture.readStatus("ooo"));
    await act(async () => fixture.writes[1].reply(403));
    expect(screen.getByRole("alert").textContent).toContain("server refused");
    expect(
      screen.getByRole("button", { name: "Retry: change to “Online”" }),
    ).toBeTruthy();
    return;
  }
  const overlap = event === "an overlapping Out of Office read";
  if (overlap) await act(async () => fixture.readStatus("ooo"));
  await act(async () => fixture.writes[1].reply(503));
  const check = screen.getByRole("button", { name: "Check" });
  check.focus();
  if (event === "a verified unchanged Away status") {
    fixture.replyToRead("away");
    await act(async () => fireEvent.click(check));
    expect(screen.getByText("Your status is still “Away”.")).toBeTruthy();
    expect(fixture.writes).toHaveLength(2);
    return;
  }
  if (event === "a poll after Check") {
    fixture.replyToRead("ooo");
    await act(async () => fireEvent.click(check));
    await act(async () => fixture.readStatus("away"));
    expect(screen.getByText(away)).toBeTruthy();
    expect(screen.queryByText("Status did not change.")).toBeNull();
    return;
  }
  if (event === "a verified return to Out of Office") {
    fixture.replyToRead("ooo");
    await act(async () => fireEvent.click(check));
    expect(screen.queryByText("Status did not change.")).toBeNull();
    fixture.replyToRead("ooo", 0, 503);
    await act(async () => fixture.readStatus("ooo"));
    expect(
      screen.getByRole("dialog", { name: "Turn off automatic replies?" }),
    ).toBeTruthy();
    expect(screen.queryByText(away)).toBeNull();
    expect(fixture.writes).toHaveLength(2);
    return;
  }
  const later = event === "a later Out of Office read";
  if (later) {
    await act(async () => fixture.readStatus("ooo"));
  } else if (event === "an unchanged refresh") {
    await act(async () => fixture.readStatus("away"));
  } else if (!overlap) {
    fixture.replyToRead("away", 0, 503);
    await act(async () => fireEvent.click(check));
  }
  if (!overlap && !later) expect(screen.getByText(away)).toBeTruthy();
  expect(screen.getByRole("alert").textContent).toContain("unclear");
  expect(screen.getByRole("button", { name: "Check" })).toBe(
    document.activeElement,
  );
  const reads = fixture.reads.length;
  fixture.replyToRead("online");
  await act(async () => fireEvent.click(check));
  expect(fixture.reads).toHaveLength(reads + 1);
  expect(fixture.writes).toHaveLength(2);
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("a confirmed refusal lets the owner explicitly retry, while a new observed status does not claim a source", async () => {
  const fixture = presenceFixture("ooo");
  const { choices } = await openPresence("Out of office");
  fireEvent.click(choices.getByRole("button", { name: "Online" }));
  const action = screen.getByRole("button", { name: "Change to “Online”" });
  fireEvent.click(action);
  await waitFor(() => expect(fixture.writes).toHaveLength(1));
  await act(async () => fixture.writes[0].reply(403));
  expect(screen.getByRole("alert").textContent).toContain("server refused");
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Retry: change to “Online”" }),
  );
  await act(async () => fixture.readStatus("away"));
  const changed = within(
    await screen.findByRole("dialog", { name: "Status already changed" }),
  );
  expect(
    changed.getByText("Current status is “Away”. Automatic replies are off."),
  ).toBeTruthy();
  expect(document.activeElement).toBe(
    within(changed.getByRole("contentinfo")).getByRole("button", {
      name: "Close",
    }),
  );
  expect(fixture.writes).toHaveLength(1);
  await act(async () => fixture.readStatus("online"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(
    screen.getByText("Status is “Online”. Automatic replies turned off."),
  ).toBeTruthy();
  expect(fixture.writes).toHaveLength(1);
});

test.each(["matching", "different", "indefinite"])(
  "the readback reports the confirmed DND deadline (%s)",
  async (matches) => {
    const fixture = presenceFixture("ooo");
    const { choices } = await openPresence("Out of office");
    fireEvent.click(choices.getByRole("button", { name: "Do not disturb" }));
    fireEvent.click(screen.getByRole("button", { name: "1 hour" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Turn on “Do not disturb”" }),
    );
    await waitFor(() => expect(fixture.writes).toHaveLength(1));
    const requested = fixture.writes[0].body.dnd_end_time;
    const rounded = Math.floor(Number(requested) / 60) * 60;
    await act(async () => fixture.writes[0].reply(503));
    const confirmed =
      matches === "indefinite"
        ? 0
        : rounded + (matches === "matching" ? 0 : 60);
    fixture.replyToRead("dnd", confirmed);
    fireEvent.click(screen.getByRole("button", { name: "Check" }));
    await waitFor(() => expect(fixture.reads).toHaveLength(2));
    if (matches === "matching")
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    else {
      const dialog = await screen.findByRole("dialog", {
        name: "Status already changed",
      });
      const expected = confirmed
        ? ":" + String(new Date(confirmed * 1000).getMinutes()).padStart(2, "0")
        : "Until you turn it off";
      expect(
        dialog.querySelector(".presence-confirm-note")?.textContent,
      ).toContain(expected);
      expect(within(dialog).getByRole("status").textContent).toContain(
        expected,
      );
    }
    expect(fixture.writes).toHaveLength(1);
  },
);

test("changing the signed connection cancels a locked Out of Office write without announcing it", async () => {
  const fixture = presenceFixture("ooo");
  const { choices } = await openPresence("Out of office");
  fireEvent.click(choices.getByRole("button", { name: "Online" }));
  fireEvent.click(screen.getByRole("button", { name: "Change to “Online”" }));
  await waitFor(() => expect(fixture.writes).toHaveLength(1));
  fixture.workspace.replaceRid(2);
  expect(fixture.writes[0].signal.aborted).toBe(true);
  await act(async () => fixture.writes[0].reply());
  expect(
    screen.queryByText("Status is “Online”. Automatic replies turned off."),
  ).toBeNull();
  expect(
    await screen.findByRole("button", {
      name: "Account",
      description: "Out of office",
    }),
  ).toBeTruthy();
});

test("closing a pending DND returns to the account button while a refusal permits retry in the same form", async () => {
  const fixture = presenceFixture("away");
  const { owner, choices } = await openPresence("Away");
  fireEvent.click(choices.getByRole("button", { name: "Do not disturb" }));
  const form = within(
    await screen.findByRole("dialog", { name: "Do not disturb" }),
  );
  const enable = form.getByRole("button", { name: "1 hour" });
  fireEvent.click(enable);
  await waitFor(() => expect(fixture.writes).toHaveLength(1));
  expect(enable.getAttribute("aria-disabled")).toBe("true");
  await act(async () => fixture.writes[0].reply(403));
  expect(form.getByRole("alert")).toBeTruthy();
  expect(owner.dataset.tooltip).toContain("Away");
  const priorError = form.getByRole("alert");
  fireEvent.click(enable);
  await waitFor(() => expect(fixture.writes).toHaveLength(2));
  expect(form.getByRole("alert")).toBe(priorError);
  expect(
    form.getByText("Updating status…").classList.contains("form-progress"),
  ).toBe(true);
  await act(async () => fixture.writes[1].reply(403));
  const nextError = form.getByRole("alert");
  expect(nextError).not.toBe(priorError);
  expect(nextError.textContent).toBe(priorError.textContent);
  fireEvent.click(enable);
  await waitFor(() => expect(fixture.writes).toHaveLength(3));
  fireEvent.click(form.getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(owner);
  expect(fixture.writes[2].signal.aborted).toBe(true);
  await act(async () => fixture.writes[2].reply());
  expect(owner.dataset.tooltip).toContain("Away");
});
