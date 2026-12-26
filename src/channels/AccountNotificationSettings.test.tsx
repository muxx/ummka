import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type ComponentProps, useRef } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ResponseError } from "../../vendor/mattermost/index.js";
import { isMobile } from "../build-platform";
import { stubPlayback } from "../device/notification-playback.test-utils.ts";
import { workspaceServerPolicy } from "../mattermost/workspace-preferences";
import { AccountNotificationSettings as NotificationPanel } from "./AccountNotificationSettings";
import { ChannelNotificationForm } from "./channel-notification-form";
import { reportSettingsError, SettingsSaveError } from "./WorkspaceFeedback";

import { useSettingsResults } from "./WorkspaceSettings";
import "./workspace-dom.test-utils";

vi.mock("../appearance/window", () => ({ windowAppearance: {} }));

type PanelProps = ComponentProps<typeof NotificationPanel>;
function AccountNotificationSettings(
  props: Omit<PanelProps, "onSaveError" | "saved">,
) {
  const account: object = props.connection;
  const dialog = useRef<HTMLDialogElement>(null);
  const { saved, announcements } = useSettingsResults(dialog, props.language);
  const onSaveError = () => reportSettingsError(account);
  return (
    <dialog open ref={dialog}>
      <NotificationPanel {...props} saved={saved} onSaveError={onSaveError} />
      <SettingsSaveError
        language={props.language}
        account={account}
        dialog={dialog}
      />
      {announcements}
    </dialog>
  );
}

let audio: ReturnType<typeof stubPlayback>;
beforeEach(() => {
  audio = stubPlayback();
});
afterEach(cleanup);

test("only a changed account melody plays and No sound stops the preview", async () => {
  const connection = {
    readOwnNotificationSettings: vi.fn(async () => ({
      desktopNotificationSound: "Bing",
    })),
    updateOwnNotification: vi
      .fn()
      .mockResolvedValueOnce({ desktopNotificationSound: "Ripple" })
      .mockResolvedValueOnce({
        desktopSound: "false",
        desktopNotificationSound: "Ripple",
      }),
  };
  render(
    <AccountNotificationSettings
      connection={connection}
      collapsedThreads
      language="en"
      online
      sessionIssue={vi.fn()}
    />,
  );
  const button = await screen.findByRole("button", { name: "Sound Bing" });
  fireEvent.click(button);
  fireEvent.keyDown(screen.getByRole("listbox"), { key: "Escape" });
  fireEvent.click(button);
  fireEvent.click(screen.getByRole("option", { name: "Bing" }));
  expect(audio.urls).toEqual([]);
  expect(connection.updateOwnNotification).not.toHaveBeenCalled();
  fireEvent.click(button);
  fireEvent.click(screen.getByRole("option", { name: "Ripple" }));
  await screen.findByText("Saved “Sound”.");
  await waitFor(() => expect(audio.play).toHaveBeenCalledOnce());
  fireEvent.click(button);
  fireEvent.click(screen.getByRole("option", { name: "No sound" }));
  await screen.findByRole("button", { name: "Sound No sound" });
  expect(audio.urls).toEqual(["/sounds/notifications/ripple.mp3"]);
  expect(audio.pause).toHaveBeenCalledOnce();
  expect(connection.updateOwnNotification.mock.calls).toEqual([
    [{ kind: "sound", value: "Ripple" }],
    [{ kind: "sound", value: "Off" }],
  ]);
});

test("No sound stops a preview after a refused selection without another write", async () => {
  const connection = {
    readOwnNotificationSettings: vi.fn(async () => ({ desktopSound: "false" })),
    updateOwnNotification: vi
      .fn()
      .mockRejectedValue(
        new ResponseError(new Response(null, { status: 403 })),
      ),
  };
  render(
    <AccountNotificationSettings
      connection={connection}
      collapsedThreads
      language="en"
      online
      sessionIssue={vi.fn()}
    />,
  );
  const button = await screen.findByRole("button", { name: "Sound No sound" });
  fireEvent.click(button);
  fireEvent.click(screen.getByRole("option", { name: "Ripple" }));
  await screen.findByText("Couldn’t save settings.");
  await waitFor(() => expect(audio.play).toHaveBeenCalledOnce());
  expect(audio.pause).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Sound No sound" }));
  fireEvent.click(screen.getByRole("option", { name: "No sound" }));
  expect(audio.pause).toHaveBeenCalledOnce();
  expect(connection.updateOwnNotification).toHaveBeenCalledOnce();
  expect(screen.getByText("Couldn’t save settings.")).toBeTruthy();
});

test("a local playback failure cannot reject a saved account melody", async () => {
  audio.play.mockImplementationOnce(() => {
    throw Error("audio unavailable");
  });
  const connection = {
    readOwnNotificationSettings: vi.fn(async () => ({
      desktopNotificationSound: "Bing",
    })),
    updateOwnNotification: vi
      .fn()
      .mockResolvedValue({ desktopNotificationSound: "Crackle" }),
  };
  render(
    <AccountNotificationSettings
      connection={connection}
      collapsedThreads
      language="en"
      online
      sessionIssue={vi.fn()}
    />,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Sound Bing" }));
  fireEvent.click(screen.getByRole("option", { name: "Crackle" }));
  await screen.findByText("Saved “Sound”.");
  await waitFor(() => expect(audio.pause).toHaveBeenCalledOnce());
  expect(connection.updateOwnNotification).toHaveBeenCalledOnce();
  expect(screen.getByRole("button", { name: "Sound Crackle" })).toBeTruthy();
});

test("push and email distinguish a retained preference from server delivery", async () => {
  const connection = {
    updateOwnNotification: vi.fn(),
    readOwnNotificationSettings: vi
      .fn()
      .mockResolvedValue({ desktop: "mention", push: "all", email: "true" }),
  };
  const sessionIssue = vi.fn();
  const panel = (push?: string, email?: string) => (
    <AccountNotificationSettings
      collapsedThreads
      connection={connection}
      delivery={
        workspaceServerPolicy(
          { SendPushNotifications: push, SendEmailNotifications: email },
          {},
        ).notificationDelivery
      }
      language="en"
      online
      sessionIssue={sessionIssue}
    />
  );
  const view = render(panel("false", "true"));
  await screen.findByRole("button", {
    name: "Notify me about Mentions and keywords",
  });
  function group(name: string) {
    const section = screen.getByRole("heading", { name }).closest("section");
    if (!section) throw Error("Missing notification section");
    return within(section);
  }
  expect(
    group("Mobile")
      .getByText("Delivery is disabled by your administrator.")
      .closest(".settings-group--plain"),
  ).toBeTruthy();
  expect(group("Mobile").queryByText("All messages")).toBeNull();
  expect(group("Email").getByText("On")).toBeTruthy();
  view.rerender(panel("true", "false"));
  expect(
    group("Mobile").getByRole("button", { name: /Notify me about All/ }),
  ).toBeTruthy();
  expect(group("Email").queryByText("On")).toBeNull();
  expect(
    group("Email").getByText("Delivery is disabled by your administrator."),
  ).toBeTruthy();
  view.rerender(panel());
  expect(
    group("Mobile")
      .getByText("Server delivery status is unavailable.")
      .closest(".settings-group--plain"),
  ).toBeTruthy();
  expect(connection.readOwnNotificationSettings).toHaveBeenCalledTimes(1);
});

test.each([
  [true, "mention", "all", ["Desktop"]],
  [true, "none", "mention", ["Mobile"]],
  [true, "mention", "mention", ["Desktop", "Mobile"]],
  [false, "mention", "mention", []],
  [true, "none", "none", []],
] as const)(
  "followed-thread rows for CRT=%s, desktop=%s, push=%s",
  async (collapsedThreads, desktop, push, expected) => {
    render(
      <AccountNotificationSettings
        connection={{
          updateOwnNotification: vi.fn(),
          readOwnNotificationSettings: async () => ({
            desktop,
            push,
            desktopThreads: "all",
            pushThreads: "all",
          }),
        }}
        delivery={{ push: true, email: false }}
        collapsedThreads={collapsedThreads}
        language="en"
        online
        sessionIssue={vi.fn()}
      />,
    );
    await screen.findByRole("heading", { name: "Desktop" });
    expect(
      screen
        .queryAllByText("Followed thread replies")
        .map((row) => row.closest("section")?.querySelector("h4")?.textContent),
    ).toEqual(
      isMobile && expected.length === 2 ? ["Mobile", "Desktop"] : expected,
    );
  },
);

test("retries the same selection and shows the confirmed melody on return", async () => {
  let profile = {
    desktop: "mention",
    desktopSound: "true",
    desktopNotificationSound: "Bing",
  };
  const connection = {
    readOwnNotificationSettings: vi.fn(async () => profile),
    updateOwnNotification: vi
      .fn()
      .mockRejectedValueOnce(
        new ResponseError(new Response(null, { status: 403 })),
      )
      .mockImplementationOnce(async () => {
        profile = { ...profile, desktopNotificationSound: "Ripple" };
        return profile;
      }),
  };
  const panel = (
    <section aria-label="Settings panel" tabIndex={-1}>
      <AccountNotificationSettings
        beforeRetry={() =>
          screen.getByRole("region", { name: "Settings panel" }).focus()
        }
        collapsedThreads
        connection={connection}
        language="en"
        online
        sessionIssue={vi.fn()}
      />
    </section>
  );
  const view = render(panel);
  fireEvent.click(await screen.findByRole("button", { name: "Sound Bing" }));
  fireEvent.click(screen.getByRole("option", { name: "Ripple" }));
  const alert = await screen.findByRole("alert");
  expect(alert.closest(".dialog-feedback")).toBeTruthy();
  expect(alert.closest(".account-notifications")).toBeNull();
  expect(screen.getByRole("button", { name: "Sound Bing" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /^Retry/ })).toBeNull();
  screen.getByRole("button", { name: "Sound Bing" }).focus();
  await userEvent.keyboard("{Enter}");
  fireEvent.click(screen.getByRole("option", { name: "Ripple" }));
  await screen.findByRole("button", { name: "Sound Ripple" });
  expect(connection.updateOwnNotification.mock.calls).toEqual([
    [{ kind: "sound", value: "Ripple" }],
    [{ kind: "sound", value: "Ripple" }],
  ]);
  await waitFor(() => expect(audio.play).toHaveBeenCalledTimes(2));
  view.unmount();
  expect(audio.pause).toHaveBeenCalledTimes(2);
  render(panel);
  await screen.findByRole("button", { name: "Sound Ripple" });
  expect(audio.urls).toHaveLength(2);
});

test("returning to the account waits for the selected change; another account opens independently", async () => {
  let profile = { desktopSound: "true", desktopNotificationSound: "Bing" };
  let finish = () => {};
  const first = {
    readOwnNotificationSettings: vi.fn(async () => profile),
    updateOwnNotification: vi.fn(
      () =>
        new Promise<typeof profile>((resolve) => {
          finish = () => {
            profile = { ...profile, desktopNotificationSound: "Upstairs" };
            resolve(profile);
          };
        }),
    ),
  };
  const second = {
    readOwnNotificationSettings: vi.fn(async () => ({ desktopSound: "false" })),
    updateOwnNotification: vi.fn(),
  };
  const panel = (connection: typeof first | typeof second) => (
    <AccountNotificationSettings
      connection={connection}
      collapsedThreads
      language="en"
      online
      sessionIssue={vi.fn()}
    />
  );
  const view = render(panel(first));
  fireEvent.click(await screen.findByRole("button", { name: "Sound Bing" }));
  fireEvent.click(screen.getByRole("option", { name: "Upstairs" }));
  expect(audio.urls).toEqual(["/sounds/notifications/upstairs.mp3"]);
  view.rerender(panel(second));
  expect(audio.pause).toHaveBeenCalledOnce();
  await screen.findByRole("button", { name: "Sound No sound" });
  expect(second.updateOwnNotification).not.toHaveBeenCalled();
  view.rerender(panel(first));
  expect(first.readOwnNotificationSettings).toHaveBeenCalledTimes(1);
  await act(async () => finish());
  await screen.findByRole("button", { name: "Sound Upstairs" });
  expect(first.readOwnNotificationSettings).toHaveBeenCalledTimes(2);
});

test("the first level and thread choices keep the default hints until the server responds", async () => {
  const updateOwnNotification = vi.fn(() => new Promise<never>(() => {}));
  render(
    <AccountNotificationSettings
      connection={{
        readOwnNotificationSettings: async () => ({}),
        updateOwnNotification,
      }}
      collapsedThreads
      language="en"
      online
      sessionIssue={vi.fn()}
    />,
  );
  const hint = await screen.findByText(
    "No level is saved. Select a value to apply it.",
  );
  const thread = screen.getByRole<HTMLInputElement>("checkbox", {
    name: "Followed thread replies",
  });
  const replyHint = screen.getByText(/Not set/);
  fireEvent.click(screen.getByRole("button", { name: /Notify me about/ }));
  fireEvent.click(screen.getByRole("option", { name: "All new messages" }));
  expect(hint.isConnected).toBe(true);
  fireEvent.click(thread);
  expect(thread.checked).toBe(true);
  expect(screen.getByText(/Not set/)).toBe(replyHint);
});

test("missing notification fields have the official defaults and remain editable", async () => {
  const updateOwnNotification = vi.fn(async () => ({ desktop: "mention" }));
  render(
    <AccountNotificationSettings
      connection={{
        readOwnNotificationSettings: async () => ({}),
        updateOwnNotification,
      }}
      collapsedThreads
      delivery={{ push: true, email: false }}
      language="en"
      online
      sessionIssue={vi.fn()}
    />,
  );
  expect(
    await screen.findAllByRole("button", {
      name: "Notify me about Mentions and keywords",
    }),
  ).toHaveLength(2);
  expect(
    screen
      .getAllByRole<HTMLInputElement>("checkbox", {
        name: "Followed thread replies",
      })
      .map((input) => input.checked),
  ).toEqual([false, false]);
  expect(
    screen.getByRole<HTMLInputElement>("checkbox", {
      name: "@channel, @here, @all",
    }).checked,
  ).toBe(false);
  const section = screen
    .getByRole("heading", { name: "Desktop" })
    .closest("section");
  if (!section) throw Error("Missing Desktop section");
  const desktop = within(section);
  expect(
    desktop.getByText("No level is saved. Select a value to apply it."),
  ).toBeTruthy();
  fireEvent.click(desktop.getByRole("button", { name: /Notify me about/ }));
  fireEvent.click(
    screen.getByRole("option", { name: "Mentions and keywords" }),
  );
  await screen.findByText("Saved “Desktop · Notify me about”.");
  expect(updateOwnNotification).toHaveBeenCalledWith({
    kind: "desktop",
    value: "mention",
  });
  expect(
    desktop.queryByText("No level is saved. Select a value to apply it."),
  ).toBeNull();
  const account = await updateOwnNotification.mock.results[0].value;
  expect(
    new ChannelNotificationForm("O", { account, channel: {} }).section(
      "desktop",
    ).level.value,
  ).toBe("mention");
});
const refusal = (status: number) =>
  new ResponseError(new Response(null, { status }));
test("one alert lasts 2.6 seconds from the latest refusal despite a parallel success", async () => {
  const profile = { desktopNotificationSound: "Bing", channel: "true" };
  const connection = {
    readOwnNotificationSettings: async () => profile,
    updateOwnNotification: vi
      .fn()
      .mockRejectedValueOnce(refusal(403))
      .mockRejectedValueOnce(refusal(403))
      .mockResolvedValue({ ...profile, channel: "false" }),
  };
  const panel = (language: "ru" | "en") => (
    <AccountNotificationSettings
      connection={connection}
      collapsedThreads
      language={language}
      online
      sessionIssue={vi.fn()}
    />
  );
  const view = render(panel("en"));
  const sound = await screen.findByRole("button", { name: "Sound Bing" });
  vi.useFakeTimers();
  try {
    const click = (node: HTMLElement) => act(async () => fireEvent.click(node));
    const option = (name: string) => screen.getByRole("option", { name });
    async function select() {
      fireEvent.click(sound);
      await click(option("Ripple"));
    }
    await select();
    const first = screen.getByRole("alert");
    act(() => vi.advanceTimersByTime(1800));
    await select();
    const last = screen.getByRole("alert");
    expect(last).not.toBe(first);
    expect(last.textContent).toBe("Couldn’t save settings.");
    await click(screen.getByRole("checkbox", { name: /@channel/ }));
    expect(screen.getByText("Saved “@channel, @here, @all”.")).toBeTruthy();
    act(() => vi.advanceTimersByTime(1800));
    await click(sound);
    act(() => vi.advanceTimersByTime(3000));
    await click(option("Bing"));
    act(() => vi.advanceTimersByTime(799));
    expect(screen.getByRole("alert")).toBe(last);
    view.rerender(panel("ru"));
    expect(last.textContent).toBe("Не удалось сохранить настройки.");
    act(() => vi.advanceTimersByTime(1));
    expect(screen.queryByRole("alert")).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

test.each(["Ripple", "No sound", "Crackle"])(
  "sound readback after a lost response (%s)",
  checkSound,
);
async function checkSound(verified: string) {
  const profile = { desktopNotificationSound: "Bing", desktopSound: "true" };
  const queued = verified === "Ripple";
  const read = vi.fn(async () => ({ ...profile }));
  const connection = {
    readOwnNotificationSettings: read,
    updateOwnNotification: vi.fn(async () => {
      profile.desktopNotificationSound = "Ripple";
      if (verified === "No sound") profile.desktopSound = "false";
      if (verified === "Ripple") throw refusal(408);
      if (verified === "Crackle") profile.desktopNotificationSound = verified;
      throw Error("lost response");
    }),
  };
  render(
    <AccountNotificationSettings
      connection={connection}
      collapsedThreads
      language="en"
      online
      sessionIssue={vi.fn()}
    />,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Sound Bing" }));
  const name = verified === "No sound" ? verified : "Ripple";
  fireEvent.click(screen.getByRole("option", { name }));
  if (queued) {
    read.mockRejectedValueOnce(Error("offline"));
    fireEvent.click(screen.getByRole("button", { name: "Sound Ripple" }));
    fireEvent.click(screen.getByRole("option", { name: "Crackle" }));
    fireEvent.click(await screen.findByRole("button", { name: "Check" }));
  }
  await screen.findByText(
    verified === name ? "Saved “Sound”." : "Couldn’t save settings.",
  );
  await screen.findByRole("button", { name: `Sound ${verified}` });
  if (verified === name) expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByRole("button", { name: /^Retry/ })).toBeNull();
  expect(connection.updateOwnNotification).toHaveBeenCalledTimes(1);
  expect(read).toHaveBeenCalledTimes(queued ? 3 : 2);
}
test("another sound choice announces its own confirmation after the old result", async () => {
  const connection = {
    readOwnNotificationSettings: vi
      .fn()
      .mockResolvedValue({ desktopNotificationSound: "Bing" }),
    updateOwnNotification: vi
      .fn()
      .mockResolvedValueOnce({ desktopNotificationSound: "Ripple" })
      .mockResolvedValueOnce({ desktopNotificationSound: "Bing" }),
  };
  render(
    <AccountNotificationSettings
      connection={connection}
      collapsedThreads
      language="en"
      online
      sessionIssue={vi.fn()}
    />,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Sound Bing" }));
  fireEvent.click(screen.getByRole("option", { name: "Ripple" }));
  const previous = await screen.findByText("Saved “Sound”.");
  fireEvent.click(screen.getByRole("button", { name: "Sound Ripple" }));
  fireEvent.click(screen.getByRole("option", { name: "Bing" }));
  expect(screen.getByText("Saved “Sound”.")).toBe(previous);
  expect(
    screen
      .getByText("Saving “Sound”…")
      .closest('[aria-live="polite"]')
      ?.contains(previous),
  ).toBe(false);
  await waitFor(() =>
    expect(screen.getByText("Saved “Sound”.")).not.toBe(previous),
  );
});

test("a picker defers both notification confirmations", async () => {
  const values = { desktopNotificationSound: "Ripple", channel: "true" };
  let finish!: () => void;
  const connection = {
    readOwnNotificationSettings: vi
      .fn()
      .mockResolvedValue({ ...values, desktopNotificationSound: "Bing" }),
    updateOwnNotification: vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = () => resolve(values);
          }),
      )
      .mockResolvedValueOnce({ ...values, channel: "false" }),
  };
  render(
    <AccountNotificationSettings
      connection={connection}
      collapsedThreads
      language="en"
      online
      sessionIssue={vi.fn()}
    />,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Sound Bing" }));
  fireEvent.click(screen.getByRole("option", { name: "Ripple" }));
  fireEvent.click(
    screen.getByRole("checkbox", { name: "@channel, @here, @all" }),
  );
  const picker = screen.getByRole("button", { name: "Sound Ripple" });
  await act(async () => {
    finish();
    fireEvent.click(picker);
  });
  expect(screen.queryByText(/^Saved/)).toBeNull();
  fireEvent.click(screen.getByRole("option", { name: "Ripple" }));
  await screen.findByText("Saved “Sound”.");
  expect(screen.getByText("Saved “@channel, @here, @all”.")).toBeTruthy();
});

test("replacing a queued sound starts a fresh delay on the same control", async () => {
  const connection = {
    readOwnNotificationSettings: vi.fn(async () => ({
      desktopNotificationSound: "Bing",
    })),
    updateOwnNotification: vi.fn(() => new Promise<never>(() => {})),
  };
  render(
    <AccountNotificationSettings
      connection={connection}
      collapsedThreads
      language="en"
      online
      sessionIssue={vi.fn()}
    />,
  );
  const sound = await screen.findByRole("button", { name: "Sound Bing" });
  vi.useFakeTimers();
  try {
    let previous: Element | undefined;
    for (const name of ["Ripple", "Crackle"]) {
      fireEvent.click(sound);
      fireEvent.click(screen.getByRole("option", { name }));
      const announcement = screen.getByText("Saving “Sound”…");
      expect(announcement).not.toBe(previous);
      if (previous) expect(previous.isConnected).toBe(false);
      previous = announcement;
      act(() => vi.advanceTimersByTime(999));
      expect(sound.getAttribute("aria-busy")).toBe("true");
      expect(sound.parentElement?.hasAttribute("data-slow")).toBe(false);
      act(() => vi.advanceTimersByTime(1));
      expect(sound.parentElement?.getAttribute("data-slow")).toBe("true");
    }
  } finally {
    vi.useRealTimers();
  }
});

test("pending changes are visible independently and a refusal only rolls back that control", async () => {
  let refuse!: () => void;
  const connection = {
    readOwnNotificationSettings: async () => ({
      desktopNotificationSound: "Bing",
      channel: "true",
    }),
    updateOwnNotification: vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            refuse = () =>
              reject(new ResponseError(new Response(null, { status: 400 })));
          }),
      )
      .mockResolvedValueOnce({
        desktopNotificationSound: "Bing",
        channel: "false",
      }),
  };
  render(
    <AccountNotificationSettings
      connection={connection}
      collapsedThreads
      language="en"
      online
      sessionIssue={vi.fn()}
    />,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Sound Bing" }));
  fireEvent.click(screen.getByRole("option", { name: "Ripple" }));
  expect(screen.getByRole("button", { name: "Sound Ripple" })).toBeTruthy();
  expect(
    Boolean(screen.getByText("Saving “Sound”…").closest(".form-progress")),
  ).toBe(true);
  expect(
    screen
      .getByRole("button", { name: "Sound Ripple" })
      .getAttribute("aria-busy"),
  ).toBe("true");
  const checkbox = screen.getByRole<HTMLInputElement>("checkbox", {
    name: "@channel, @here, @all",
  });
  fireEvent.click(checkbox);
  expect(checkbox.checked).toBe(false);
  await act(async () => {
    await Promise.resolve();
    refuse();
  });
  await screen.findByRole("alert");
  expect(screen.getByRole("button", { name: "Sound Bing" })).toBeTruthy();
  expect(checkbox.checked).toBe(false);
  expect(connection.updateOwnNotification).toHaveBeenCalledTimes(2);
});

test("checking an unknown result reads without replaying a refused change", async () => {
  const values = { desktopNotificationSound: "Bing", channel: "true" };
  const connection = {
    readOwnNotificationSettings: vi
      .fn()
      .mockResolvedValueOnce(values)
      .mockRejectedValueOnce(Error("offline"))
      .mockResolvedValueOnce(values),
    updateOwnNotification: vi
      .fn()
      .mockRejectedValueOnce(
        new ResponseError(new Response(null, { status: 403 })),
      )
      .mockRejectedValueOnce(Error("unknown"))
      .mockResolvedValueOnce({ ...values, desktopNotificationSound: "Ripple" }),
  };
  render(
    <AccountNotificationSettings
      connection={connection}
      collapsedThreads
      language="en"
      online
      sessionIssue={vi.fn()}
    />,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Sound Bing" }));
  fireEvent.click(screen.getByRole("option", { name: "Ripple" }));
  await screen.findByText("Couldn’t save settings.");
  fireEvent.click(
    screen.getByRole("checkbox", { name: "@channel, @here, @all" }),
  );
  const readError = await screen.findByText("Couldn’t load your settings.");
  fireEvent.click(within(readError).getByRole("button", { name: "Check" }));
  await waitFor(() => expect(readError.isConnected).toBe(false));
  expect(connection.updateOwnNotification).toHaveBeenCalledTimes(2);
  const picker = await screen.findByRole("button", { name: "Sound Bing" });
  await waitFor(() => expect(picker.hasAttribute("aria-disabled")).toBe(false));
  fireEvent.click(picker);
  fireEvent.click(screen.getByRole("option", { name: "Ripple" }));
  await screen.findByText("Saved “Sound”.");
  expect(connection.readOwnNotificationSettings).toHaveBeenCalledTimes(3);
  expect(connection.updateOwnNotification).toHaveBeenLastCalledWith({
    kind: "sound",
    value: "Ripple",
  });
});

test("a refusal while offline allows a fresh selection after reconnecting", async () => {
  let refuse!: () => void;
  const connection = {
    readOwnNotificationSettings: vi.fn(async () => ({
      desktopNotificationSound: "Bing",
    })),
    updateOwnNotification: vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            refuse = () =>
              reject(new ResponseError(new Response(null, { status: 403 })));
          }),
      )
      .mockResolvedValueOnce({ desktopNotificationSound: "Ripple" }),
  };
  const sessionIssue = vi.fn();
  const panel = (online: boolean) => (
    <AccountNotificationSettings
      connection={connection}
      collapsedThreads
      language="en"
      online={online}
      sessionIssue={sessionIssue}
    />
  );
  const view = render(panel(true));
  fireEvent.click(await screen.findByRole("button", { name: "Sound Bing" }));
  fireEvent.click(screen.getByRole("option", { name: "Ripple" }));
  await waitFor(() =>
    expect(connection.updateOwnNotification).toHaveBeenCalledTimes(1),
  );
  view.rerender(panel(false));
  await act(async () => refuse());
  view.rerender(panel(true));
  await screen.findByText("Couldn’t save settings.");
  const picker = await screen.findByRole("button", { name: "Sound Bing" });
  await waitFor(() => expect(picker.hasAttribute("aria-disabled")).toBe(false));
  fireEvent.click(picker);
  fireEvent.click(screen.getByRole("option", { name: "Ripple" }));
  await screen.findByText("Saved “Sound”.");
  expect(connection.readOwnNotificationSettings).toHaveBeenCalledTimes(2);
  expect(connection.updateOwnNotification).toHaveBeenCalledTimes(2);
});
test("a retained unsupported melody cannot enable sound or dismiss the chooser", async () => {
  const connection = {
    readOwnNotificationSettings: async () => ({
      desktopSound: "false",
      desktopNotificationSound: "Starling",
    }),
    updateOwnNotification: vi.fn(),
  };
  render(
    <AccountNotificationSettings
      connection={connection}
      collapsedThreads
      language="en"
      online
      sessionIssue={vi.fn()}
    />,
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Sound No sound" }),
  );
  const unknown = screen.getByRole("option", { name: /Starling/ });
  expect(unknown.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(unknown);
  expect(screen.getByRole("listbox")).toBeTruthy();
  expect(connection.updateOwnNotification).not.toHaveBeenCalled();
});

test("a write acknowledged during reconnect does not unlock editing before the fresh read", async () => {
  const values = { desktopNotificationSound: "Bing", channel: "true" };
  const updated = { ...values, desktopNotificationSound: "Ripple" };
  let saved!: () => void;
  let loaded!: () => void;
  const connection = {
    readOwnNotificationSettings: vi
      .fn()
      .mockResolvedValueOnce(values)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            loaded = () => resolve(updated);
          }),
      ),
    updateOwnNotification: vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            saved = () => resolve(updated);
          }),
      )
      .mockResolvedValueOnce({ ...updated, channel: "false" }),
  };
  const sessionIssue = vi.fn();
  const panel = (online: boolean) => (
    <AccountNotificationSettings
      connection={connection}
      collapsedThreads
      language="en"
      online={online}
      sessionIssue={sessionIssue}
    />
  );
  const view = render(panel(true));
  fireEvent.click(await screen.findByRole("button", { name: "Sound Bing" }));
  fireEvent.click(screen.getByRole("option", { name: "Ripple" }));
  await waitFor(() =>
    expect(connection.updateOwnNotification).toHaveBeenCalledTimes(1),
  );
  view.rerender(panel(false));
  view.rerender(panel(true));
  await act(async () => saved());
  const channel = screen.getByRole<HTMLInputElement>("checkbox", {
    name: "@channel, @here, @all",
  });
  expect(channel.disabled).toBe(true);
  await act(async () => loaded());
  expect(channel.disabled).toBe(false);
  fireEvent.click(channel);
  await screen.findByText("Saved “@channel, @here, @all”.");
  expect(channel.checked).toBe(false);
});

test("closing the panel lets an issued write finish and discards a selection still queued locally", async () => {
  let finish!: () => void;
  const connection = {
    readOwnNotificationSettings: async () => ({
      desktopNotificationSound: "Bing",
      channel: "true",
    }),
    updateOwnNotification: vi.fn(
      () =>
        new Promise<{ desktopNotificationSound: string; channel: string }>(
          (resolve) => {
            finish = () =>
              resolve({ desktopNotificationSound: "Ripple", channel: "true" });
          },
        ),
    ),
  };
  const view = render(
    <AccountNotificationSettings
      connection={connection}
      collapsedThreads
      language="en"
      online
      sessionIssue={vi.fn()}
    />,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Sound Bing" }));
  fireEvent.click(screen.getByRole("option", { name: "Ripple" }));
  fireEvent.click(
    screen.getByRole("checkbox", { name: "@channel, @here, @all" }),
  );
  view.unmount();
  await act(async () => finish());
  expect(connection.updateOwnNotification.mock.calls).toEqual([
    [{ kind: "sound", value: "Ripple" }],
  ]);
});
test("a fresh selection follows the current delivery policy", async () => {
  const values = { push: "mention" };
  const connection = {
    readOwnNotificationSettings: async () => values,
    updateOwnNotification: vi
      .fn()
      .mockRejectedValueOnce(
        new ResponseError(new Response(null, { status: 403 })),
      )
      .mockResolvedValueOnce({ push: "none" }),
  };
  const sessionIssue = vi.fn();
  const panel = (push: boolean) => (
    <AccountNotificationSettings
      connection={connection}
      collapsedThreads
      delivery={{ push, email: false }}
      language="en"
      online
      sessionIssue={sessionIssue}
    />
  );
  const view = render(panel(true));
  const section = (
    await screen.findByRole("heading", { name: "Mobile" })
  ).closest("section");
  if (!section) throw Error("Missing Mobile section");
  fireEvent.click(
    within(section).getByRole("button", { name: /Notify me about/ }),
  );
  fireEvent.click(screen.getByRole("option", { name: "Nothing" }));
  await screen.findByRole("alert");
  view.rerender(panel(false));
  expect(screen.queryByRole("button", { name: /^Retry/ })).toBeNull();
  expect(within(section).queryByRole("button")).toBeNull();
  expect(connection.updateOwnNotification).toHaveBeenCalledTimes(1);
  view.rerender(panel(true));
  const mobile = screen
    .getByRole("heading", { name: "Mobile" })
    .closest("section");
  if (!mobile) throw Error("Missing Mobile section");
  fireEvent.click(
    within(mobile).getByRole("button", { name: /Notify me about/ }),
  );
  fireEvent.click(screen.getByRole("option", { name: "Nothing" }));
  await screen.findByText("Saved “Mobile · Notify me about”.");
});
test("thread controls follow confirmed levels while a level change can still roll back", async () => {
  let refuse!: () => void;
  const connection = {
    readOwnNotificationSettings: async () => ({ desktop: "all" }),
    updateOwnNotification: vi.fn(
      () =>
        new Promise<never>((_res, rej) => {
          refuse = () =>
            rej(new ResponseError(new Response(null, { status: 403 })));
        }),
    ),
  };
  render(
    <AccountNotificationSettings
      connection={connection}
      collapsedThreads
      language="en"
      online
      sessionIssue={vi.fn()}
    />,
  );
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Notify me about All new messages",
    }),
  );
  fireEvent.click(
    screen.getByRole("option", { name: "Mentions and keywords" }),
  );
  const level = screen.getByRole("button", {
    name: "Notify me about Mentions and keywords",
  });
  level.focus();
  expect(
    screen.queryByRole("checkbox", { name: "Followed thread replies" }),
  ).toBeNull();
  await act(async () => refuse());
  expect(document.activeElement).toBe(level);
  expect(
    screen.queryByRole("checkbox", { name: "Followed thread replies" }),
  ).toBeNull();
});

test("a queued mobile selection obeys the policy at dispatch", async () => {
  const values = { desktopNotificationSound: "Bing", push: "mention" };
  let saved!: () => void;
  const connection = {
    readOwnNotificationSettings: async () => values,
    updateOwnNotification: vi.fn(
      () =>
        new Promise<typeof values>((resolve) => {
          saved = () =>
            resolve({ ...values, desktopNotificationSound: "Ripple" });
        }),
    ),
  };
  const sessionIssue = vi.fn();
  const panel = (push: boolean) => (
    <AccountNotificationSettings
      connection={connection}
      collapsedThreads
      delivery={{ push, email: false }}
      language="en"
      online
      sessionIssue={sessionIssue}
    />
  );
  const view = render(panel(true));
  fireEvent.click(await screen.findByRole("button", { name: "Sound Bing" }));
  fireEvent.click(screen.getByRole("option", { name: "Ripple" }));
  const section = screen
    .getByRole("heading", { name: "Mobile" })
    .closest("section");
  if (!section) throw Error("Missing Mobile section");
  fireEvent.click(
    within(section).getByRole("button", { name: /Notify me about/ }),
  );
  fireEvent.click(screen.getByRole("option", { name: "All new messages" }));
  view.rerender(panel(false));
  await act(async () => saved());
  expect(connection.updateOwnNotification).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("button", { name: /^Retry:/ })).toBeNull();
});
test("confirming a level restores focus from its disappearing thread control to the parent selector", async () => {
  let saved!: () => void;
  const connection = {
    readOwnNotificationSettings: async () => ({ desktop: "mention" }),
    updateOwnNotification: vi.fn(
      () =>
        new Promise<{ desktop: string }>((resolve) => {
          saved = () => resolve({ desktop: "all" });
        }),
    ),
  };
  render(
    <AccountNotificationSettings
      connection={connection}
      collapsedThreads
      language="en"
      online
      sessionIssue={vi.fn()}
    />,
  );
  const level = await screen.findByRole("button", {
    name: "Notify me about Mentions and keywords",
  });
  fireEvent.click(level);
  fireEvent.click(screen.getByRole("option", { name: "All new messages" }));
  screen.getByRole("checkbox", { name: "Followed thread replies" }).focus();
  await act(async () => saved());
  expect(
    screen.queryByRole("checkbox", { name: "Followed thread replies" }),
  ).toBeNull();
  expect(document.activeElement).toBe(level);
});

test.each(["desktopThreads", "pushThreads"] as const)(
  "a missing %s preference can be enabled directly",
  async (kind) => {
    const profile = { desktop: "mention", push: "mention" };
    const connection = {
      readOwnNotificationSettings: async () => profile,
      updateOwnNotification: vi.fn(async () => ({ ...profile, [kind]: "all" })),
    };
    render(
      <AccountNotificationSettings
        connection={connection}
        collapsedThreads
        delivery={{ push: true, email: false }}
        language="en"
        online
        sessionIssue={vi.fn()}
      />,
    );
    const section = (
      await screen.findByRole("heading", {
        name: kind === "desktopThreads" ? "Desktop" : "Mobile",
      })
    ).closest("section");
    if (!section) throw Error("Missing device section");
    const device = kind === "desktopThreads" ? "desktop" : "push";
    const channel = new ChannelNotificationForm("O", {
      account: profile,
      channel: {},
    });
    expect(channel.section(device).threads.value).toBe("mention");
    channel.setThreads(device, "all");
    expect(channel.changes[kind]).toBe("all");
    const check = within(section).getByRole<HTMLInputElement>("checkbox", {
      name: "Followed thread replies",
      description: /Not set/,
    });
    expect(check.checked).toBe(false);
    fireEvent.click(check);
    await screen.findByText(/Saved .*Followed thread replies/);
    expect(connection.updateOwnNotification).toHaveBeenCalledWith({
      kind,
      value: true,
    });
    const stored = await connection.updateOwnNotification.mock.results[0].value;
    expect(
      new ChannelNotificationForm("O", {
        account: stored,
        channel: {},
      }).section(device).threads.value,
    ).toBe("all");
    expect(check.checked).toBe(true);
    expect(within(section).queryByText(/Not set/)).toBeNull();
  },
);
test("an unverified parent level blocks a queued thread edit until a fresh profile is available", async () => {
  let lose!: () => void;
  const connection = {
    readOwnNotificationSettings: vi
      .fn()
      .mockResolvedValueOnce({ desktop: "mention", desktopThreads: "all" })
      .mockRejectedValueOnce(Error("offline"))
      .mockResolvedValueOnce({ desktop: "all", desktopThreads: "all" }),
    updateOwnNotification: vi.fn().mockImplementationOnce(
      () =>
        new Promise((_res, reject) => {
          lose = () => reject(Error("lost"));
        }),
    ),
  };
  render(
    <AccountNotificationSettings
      connection={connection}
      collapsedThreads
      language="en"
      online
      sessionIssue={vi.fn()}
    />,
  );
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Notify me about Mentions and keywords",
    }),
  );
  fireEvent.click(screen.getByRole("option", { name: "All new messages" }));
  fireEvent.click(
    screen.getByRole("checkbox", { name: "Followed thread replies" }),
  );
  await act(async () => lose());
  const loadError = await screen.findByText("Couldn’t load your settings.");
  expect(connection.updateOwnNotification).toHaveBeenCalledTimes(1);
  fireEvent.click(within(loadError).getByRole("button", { name: "Check" }));
  await screen.findByRole("button", {
    name: "Notify me about All new messages",
  });
  expect(
    screen.queryByRole("checkbox", { name: "Followed thread replies" }),
  ).toBeNull();
  expect(screen.queryByRole("button", { name: /^Retry:/ })).toBeNull();
});

test("selecting a pending suggested level twice cannot replay it after readback", async () => {
  let lose!: () => void;
  const connection = {
    readOwnNotificationSettings: vi
      .fn()
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({ desktop: "none" }),
    updateOwnNotification: vi.fn().mockImplementationOnce(
      () =>
        new Promise((_res, rej) => {
          lose = () => rej(Error("lost"));
        }),
    ),
  };
  render(
    <AccountNotificationSettings
      connection={connection}
      collapsedThreads
      language="en"
      online
      sessionIssue={vi.fn()}
    />,
  );
  const level = await screen.findByRole("button", {
    name: "Notify me about Mentions and keywords",
  });
  for (let i = 0; i < 2; i++) {
    fireEvent.click(level);
    fireEvent.click(
      screen.getByRole("option", { name: "Mentions and keywords" }),
    );
  }
  await act(async () => lose());
  await screen.findByRole("button", { name: "Notify me about Nothing" });
  expect(connection.updateOwnNotification).toHaveBeenCalledTimes(1);
});
test("going offline keeps the slow thread checkbox checked and disabled", async () => {
  const connection = {
    readOwnNotificationSettings: async () => ({
      desktop: "mention",
      desktopThreads: "mention",
    }),
    updateOwnNotification: vi.fn(() => new Promise<never>(() => {})),
  };
  const panel = (online: boolean) => (
    <AccountNotificationSettings
      connection={connection}
      collapsedThreads
      language="en"
      online={online}
      sessionIssue={vi.fn()}
    />
  );
  const view = render(panel(true));
  const box = await screen.findByRole<HTMLInputElement>("checkbox", {
    name: "Followed thread replies",
  });
  vi.useFakeTimers();
  try {
    fireEvent.click(box);
    act(() => vi.advanceTimersByTime(1000));
    expect(box.checked).toBe(true);
    expect(box.disabled).toBe(false);
    view.rerender(panel(false));
    expect(box.matches("[data-slow=true] > input:disabled:checked")).toBe(true);
    expect(connection.updateOwnNotification).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

test("a reconnect invalidates eligibility for a thread change queued before disconnect", async () => {
  let refuse!: () => void;
  const connection = {
    readOwnNotificationSettings: vi
      .fn()
      .mockResolvedValueOnce({ desktop: "mention", desktopThreads: "all" })
      .mockResolvedValueOnce({ desktop: "all" }),
    updateOwnNotification: vi.fn().mockImplementationOnce(
      () =>
        new Promise((_res, rej) => {
          refuse = () =>
            rej(new ResponseError(new Response(null, { status: 403 })));
        }),
    ),
  };
  const sessionIssue = vi.fn();
  const panel = (online: boolean) => (
    <AccountNotificationSettings
      connection={connection}
      collapsedThreads
      language="en"
      online={online}
      sessionIssue={sessionIssue}
    />
  );
  const view = render(panel(true));
  fireEvent.click(await screen.findByRole("button", { name: "Sound Bing" }));
  fireEvent.click(screen.getByRole("option", { name: "Ripple" }));
  fireEvent.click(
    screen.getByRole("checkbox", { name: "Followed thread replies" }),
  );
  view.rerender(panel(false));
  view.rerender(panel(true));
  await act(async () => refuse());
  await screen.findByRole("button", {
    name: "Notify me about All new messages",
  });
  expect(connection.updateOwnNotification).toHaveBeenCalledTimes(1);
  expect(
    screen.queryByRole("checkbox", { name: "Followed thread replies" }),
  ).toBeNull();
});

test("returning to notifications restores the same pending choice and deadline", async () => {
  let finish!: () => void;
  const connection = {
    readOwnNotificationSettings: vi
      .fn()
      .mockResolvedValueOnce({ desktopNotificationSound: "Bing" })
      .mockResolvedValue({ desktopNotificationSound: "Ripple" }),
    updateOwnNotification: vi.fn(
      () =>
        new Promise<{ desktopNotificationSound: string }>((resolve) => {
          finish = () => resolve({ desktopNotificationSound: "Ripple" });
        }),
    ),
  };
  const panel = (
    <AccountNotificationSettings
      connection={connection}
      collapsedThreads
      language="en"
      online
      sessionIssue={vi.fn()}
    />
  );
  const first = render(panel);
  const sound = await screen.findByRole("button", { name: "Sound Bing" });
  vi.useFakeTimers();
  try {
    fireEvent.click(sound);
    fireEvent.click(screen.getByRole("option", { name: "Ripple" }));
    first.unmount();
    act(() => vi.advanceTimersByTime(700));
    vi.setSystemTime(Date.now() - 3_600_000);
    const second = render(panel);
    const pending = () => screen.getByRole("button", { name: "Sound Ripple" });
    expect(pending().getAttribute("aria-busy")).toBe("true");
    act(() => vi.advanceTimersByTime(299));
    expect(pending().closest("[data-slow=true]")).toBeNull();
    act(() => vi.advanceTimersByTime(1));
    expect(pending().closest("[data-slow=true]")).toBeTruthy();
    second.unmount();
    render(panel);
    expect(pending().closest("[data-slow=true]")).toBeTruthy();
    await act(async () => finish());
    expect(pending().hasAttribute("aria-busy")).toBe(false);
    expect(pending().closest("[data-slow=true]")).toBeNull();
    expect(connection.updateOwnNotification).toHaveBeenCalledOnce();
    expect(screen.queryByText("Saved “Sound”.")).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

test.each(["online", "offline", "closed"])(
  "returning to notifications restores the sound refusal received while %s",
  async (when) => {
    let refuse!: () => void;
    const connection = {
      readOwnNotificationSettings: vi.fn(async () => ({
        desktopNotificationSound: "Bing",
      })),
      updateOwnNotification: vi.fn(
        () =>
          new Promise<never>((_, reject) => {
            refuse = () =>
              reject(new ResponseError(new Response(null, { status: 400 })));
          }),
      ),
    };
    const sessionIssue = vi.fn();
    const panel = (online: boolean) => (
      <AccountNotificationSettings
        connection={connection}
        collapsedThreads
        language="en"
        online={online}
        sessionIssue={sessionIssue}
      />
    );
    const first = render(panel(true));
    const sound = await screen.findByRole("button", { name: "Sound Bing" });
    vi.useFakeTimers();
    try {
      fireEvent.click(sound);
      fireEvent.click(screen.getByRole("option", { name: "Ripple" }));
      first.unmount();
      if (when === "closed") await act(async () => refuse());
      const second = render(panel(when === "closed"));
      act(() => vi.advanceTimersByTime(1100));
      if (when === "online") {
        second.rerender(panel(true));
        const pending = screen.getByRole("button", { name: "Sound Ripple" });
        expect(pending.getAttribute("aria-busy")).toBe("true");
        expect(pending.closest("[data-slow=true]")).toBeTruthy();
      }
      if (when !== "closed") await act(async () => refuse());
      else await act(async () => {});
      if (when === "offline") {
        expect(
          screen
            .getByRole("button", { name: "Sound Bing" })
            .hasAttribute("aria-disabled"),
        ).toBe(true);
        await act(async () => second.rerender(panel(true)));
      }
      expect(
        screen
          .getByRole("button", { name: "Sound Bing" })
          .hasAttribute("aria-busy"),
      ).toBe(false);
      expect(Boolean(screen.queryByText("Couldn’t save settings."))).toBe(
        when !== "closed",
      );
      expect(connection.updateOwnNotification).toHaveBeenCalledOnce();
      fireEvent.click(screen.getByRole("button", { name: "Sound Bing" }));
      fireEvent.click(screen.getByRole("option", { name: "Ripple" }));
      expect(connection.updateOwnNotification).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  },
);

test.each(["before", "after", "failed verification"])(
  "the pending sound stays visible through readback on return (%s)",
  async (when) => {
    let lose!: () => void;
    let finish!: () => void;
    const connection = {
      readOwnNotificationSettings: vi
        .fn()
        .mockResolvedValueOnce({ desktopNotificationSound: "Bing" })
        .mockImplementationOnce(
          () =>
            new Promise((resolve, reject) => {
              finish = () =>
                when === "failed verification"
                  ? reject(new TypeError("failed"))
                  : resolve({ desktopNotificationSound: "Bing" });
            }),
        ),
      updateOwnNotification: vi.fn(
        () =>
          new Promise<never>((_, reject) => {
            lose = () => reject(new TypeError("lost"));
          }),
      ),
    };
    const panel = (
      <AccountNotificationSettings
        connection={connection}
        collapsedThreads
        language="en"
        online
        sessionIssue={vi.fn()}
      />
    );
    const first = render(panel);
    fireEvent.click(await screen.findByRole("button", { name: "Sound Bing" }));
    vi.useFakeTimers();
    try {
      fireEvent.click(screen.getByRole("option", { name: "Ripple" }));
      first.unmount();
      act(() => vi.advanceTimersByTime(700));
      if (when === "before") await act(async () => lose());
      render(panel);
      if (when !== "before") await act(async () => lose());
      await act(async () => vi.advanceTimersByTimeAsync(300));
      const sound = screen.getByRole("button", { name: "Sound Ripple" });
      expect(sound.getAttribute("aria-busy")).toBe("true");
      expect(sound.closest("[data-slow=true]")).toBeTruthy();
      await act(async () => finish());
      expect(sound.hasAttribute("aria-busy")).toBe(false);
      expect(sound.closest("[data-slow=true]")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
    if (when === "failed verification") {
      expect(screen.getByRole("alert")).toBeTruthy();
      cleanup();
      connection.readOwnNotificationSettings.mockResolvedValueOnce({
        desktopNotificationSound: "Ripple",
      });
      render(panel);
      await screen.findByRole("button", { name: "Sound Ripple" });
      expect(screen.queryByText("Saved “Sound”.")).toBeNull();
      expect(connection.readOwnNotificationSettings).toHaveBeenCalledTimes(3);
    } else {
      expect(screen.getByText("Couldn’t save settings.")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Sound Bing" })).toBeTruthy();
      expect(connection.readOwnNotificationSettings).toHaveBeenCalledTimes(2);
    }
    expect(connection.updateOwnNotification).toHaveBeenCalledOnce();
  },
);

test("reopening cannot retry a sound superseded by an offline selection", async () => {
  let refuse!: () => void;
  const connection = {
    readOwnNotificationSettings: async () => ({
      desktopNotificationSound: "Bing",
    }),
    updateOwnNotification: vi.fn(
      () =>
        new Promise<never>((_, reject) => {
          refuse = () =>
            reject(new ResponseError(new Response(null, { status: 400 })));
        }),
    ),
  };
  const sessionIssue = vi.fn();
  const panel = (online: boolean) => (
    <AccountNotificationSettings
      connection={connection}
      collapsedThreads
      language="en"
      online={online}
      sessionIssue={sessionIssue}
    />
  );
  const first = render(panel(true));
  fireEvent.click(await screen.findByRole("button", { name: "Sound Bing" }));
  fireEvent.click(screen.getByRole("option", { name: "Ripple" }));
  fireEvent.click(screen.getByRole("button", { name: "Sound Ripple" }));
  fireEvent.click(screen.getByRole("option", { name: "Crackle" }));
  first.rerender(panel(false));
  await act(async () => refuse());
  await act(async () => first.rerender(panel(true)));
  expect(screen.getByText("Couldn’t save settings.")).toBeTruthy();
  first.unmount();
  render(panel(true));
  await screen.findByRole("button", { name: "Sound Bing" });
  expect(screen.queryByText("Couldn’t save settings.")).toBeNull();
  expect(connection.updateOwnNotification).toHaveBeenCalledOnce();
});

test("a refusal delivered after closing Settings does not replay", async () => {
  const connection = {
    readOwnNotificationSettings: async () => ({
      desktopNotificationSound: "Bing",
    }),
    updateOwnNotification: async () => {
      throw new ResponseError(new Response(null, { status: 400 }));
    },
  };
  const panel = (
    <AccountNotificationSettings
      connection={connection}
      collapsedThreads
      language="en"
      online
      sessionIssue={vi.fn()}
    />
  );
  const first = render(panel);
  fireEvent.click(await screen.findByRole("button", { name: "Sound Bing" }));
  fireEvent.click(screen.getByRole("option", { name: "Ripple" }));
  first.unmount();
  await act(async () => {});
  render(panel);
  await screen.findByRole("button", { name: "Sound Bing" });
  expect(screen.queryByText("Couldn’t save settings.")).toBeNull();
});

test("an issued change updates the offline cache even after its panel closes", async () => {
  const values = { desktopNotificationSound: "Bing" };
  let saved!: () => void;
  const connection = {
    readOwnNotificationSettings: vi.fn(async () => values),
    updateOwnNotification: vi.fn(
      () =>
        new Promise<typeof values>((resolve) => {
          saved = () => resolve({ desktopNotificationSound: "Ripple" });
        }),
    ),
  };
  const sessionIssue = vi.fn();
  const panel = (online: boolean) => (
    <AccountNotificationSettings
      connection={connection}
      collapsedThreads
      language="en"
      online={online}
      sessionIssue={sessionIssue}
    />
  );
  const view = render(panel(true));
  fireEvent.click(await screen.findByRole("button", { name: "Sound Bing" }));
  fireEvent.click(screen.getByRole("option", { name: "Ripple" }));
  view.unmount();
  render(panel(false));
  expect(screen.getByRole("button", { name: "Sound Bing" })).toBeTruthy();
  await act(async () => saved());
  expect(screen.getByRole("button", { name: "Sound Ripple" })).toBeTruthy();
  expect(connection.readOwnNotificationSettings).toHaveBeenCalledTimes(1);
});
test("a mounted polite status region announces a choice from dispatch to confirmation", async () => {
  let saved!: () => void;
  const values = { desktopNotificationSound: "Bing" };
  const connection = {
    readOwnNotificationSettings: async () => values,
    updateOwnNotification: vi.fn(
      () =>
        new Promise<typeof values>((resolve) => {
          saved = () => resolve({ desktopNotificationSound: "Ripple" });
        }),
    ),
  };
  const panel = (language: "ru" | "en") => (
    <AccountNotificationSettings
      connection={connection}
      collapsedThreads
      language={language}
      online
      sessionIssue={vi.fn()}
    />
  );
  const view = render(panel("en"));
  const sound = await screen.findByRole("button", { name: "Sound Bing" });
  const [status, result] = screen.getAllByRole("status");
  expect(status.textContent).toBe("");
  fireEvent.click(sound);
  fireEvent.click(screen.getByRole("option", { name: "Ripple" }));
  expect(status.textContent).toContain("Saving “Sound”");
  view.rerender(panel("ru"));
  expect(status.textContent).toContain("Сохраняем «Звук»");
  await act(async () => saved());
  expect(screen.getAllByRole("status")[0]).toBe(status);
  expect(status.textContent).toBe("");
  expect(result.textContent).toContain("Сохранена настройка «Звук».");
  expect(result.closest(".workspace-announcement")).toBeTruthy();
});

test.each(["trigger", "picker", "checkbox"])(
  "revoking mobile delivery returns focus from the %s to its settings heading",
  async (control) => {
    const connection = {
      readOwnNotificationSettings: vi.fn(async () => ({ push: "mention" })),
      updateOwnNotification: vi.fn(),
    };
    const issue = vi.fn();
    const panel = (push: boolean) => (
      <AccountNotificationSettings
        connection={connection}
        online
        collapsedThreads
        language="en"
        sessionIssue={issue}
        delivery={{ email: true, push }}
      />
    );
    const view = render(panel(true));
    const heading = await screen.findByRole("heading", { name: "Mobile" });
    const section = heading.closest("section");
    if (!section) throw new Error("Missing Mobile settings section");
    const button = within(section).getByRole("button", {
      name: /Notify me about/u,
    });
    button.focus();
    if (control === "picker") {
      await userEvent.setup().keyboard("{Enter}");
      expect(document.activeElement).toBe(screen.getByRole("listbox"));
    } else if (control === "checkbox") {
      within(section)
        .getByRole("checkbox", { name: "Followed thread replies" })
        .focus();
    }
    view.rerender(panel(false));
    expect(document.activeElement).toBe(heading);
    expect(
      within(section).getByText("Delivery is disabled by your administrator."),
    ).toBeTruthy();
  },
);
