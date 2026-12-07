import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { workspaceServerPolicy } from "../mattermost/workspace-preferences";
import { AccountNotificationSettings } from "./AccountNotificationSettings";

afterEach(cleanup);

test("push and email distinguish a retained preference from server delivery", async () => {
  const connection = {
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
  await screen.findByText("Mentions");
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
  expect(group("Mobile").getByText("All messages")).toBeTruthy();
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
    ).toEqual(expected);
  },
);
