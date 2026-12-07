import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { ResponseError } from "../../vendor/mattermost/index.js";
import { isMobile } from "../build-platform";
import { workspaceServerPolicy } from "../mattermost/workspace-preferences";
import { AccountNotificationSettings } from "./AccountNotificationSettings";

import "./workspace-dom.test-utils";

afterEach(cleanup);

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
    group("Mobile").getByText("Delivery is disabled by your administrator."),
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
    group("Mobile").getByText("Server delivery status is unavailable."),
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
    <AccountNotificationSettings
      collapsedThreads
      connection={connection}
      language="en"
      online
      sessionIssue={vi.fn()}
    />
  );
  const view = render(panel);
  fireEvent.click(await screen.findByRole("button", { name: "Sound Bing" }));
  fireEvent.click(screen.getByRole("option", { name: "Ripple" }));
  await screen.findByRole("alert");
  expect(screen.getByRole("button", { name: "Sound Bing" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await screen.findByRole("button", { name: "Sound Ripple" });
  expect(connection.updateOwnNotification.mock.calls).toEqual([
    [{ kind: "sound", value: "Ripple" }],
    [{ kind: "sound", value: "Ripple" }],
  ]);
  view.unmount();
  render(panel);
  await screen.findByRole("button", { name: "Sound Ripple" });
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
  view.rerender(panel(second));
  await screen.findByRole("button", { name: "Sound No sound" });
  expect(second.updateOwnNotification).not.toHaveBeenCalled();
  view.rerender(panel(first));
  expect(first.readOwnNotificationSettings).toHaveBeenCalledTimes(1);
  await act(async () => finish());
  await screen.findByRole("button", { name: "Sound Upstairs" });
  expect(first.readOwnNotificationSettings).toHaveBeenCalledTimes(2);
});

test("missing notification fields have the official defaults and remain editable", async () => {
  render(
    <AccountNotificationSettings
      connection={{
        readOwnNotificationSettings: async () => ({}),
        updateOwnNotification: vi.fn(),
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
  ).toEqual([true, true]);
  expect(
    screen.getByRole<HTMLInputElement>("checkbox", {
      name: "@channel, @here, @all",
    }).checked,
  ).toBe(false);
});
test("a dropped response reads the current server choice before accepting a new selection", async () => {
  const profile = { desktopNotificationSound: "Bing" };
  const connection = {
    readOwnNotificationSettings: vi.fn(async () => ({ ...profile })),
    updateOwnNotification: vi.fn(async () => {
      profile.desktopNotificationSound = "Ripple";
      profile.desktopNotificationSound = "Crackle"; // a later change from another device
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
  fireEvent.click(screen.getByRole("option", { name: "Ripple" }));
  await screen.findByRole("button", { name: "Sound Crackle" });
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  expect(connection.updateOwnNotification).toHaveBeenCalledTimes(1);
  expect(connection.readOwnNotificationSettings).toHaveBeenCalledTimes(2);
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
  expect(screen.getByText("Saving “Sound”…")).toBeTruthy();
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
