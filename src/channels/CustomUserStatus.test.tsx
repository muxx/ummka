import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { createWarmAuthorProfiles } from "../mattermost/account-profile-observations.ts";
import { channelProfile } from "../mattermost/channel-profiles.ts";
import { CustomStatusDetail, CustomStatusName } from "./CustomUserStatus.tsx";
import { ProfileCardSettings } from "./profile-card-settings.ts";

const id = "v".repeat(26);
const profile = channelProfile({ id, username: "vera", updateAt: 5 });

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

test("updates the existing name and profile surfaces together and expires without moving focus", () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-06T20:59:59Z"));
  const profiles = createWarmAuthorProfiles();
  const view = render(
    <ProfileCardSettings
      value={{ statusProfiles: profiles, readerZone: "Europe/Moscow" }}
    >
      <button type="button" aria-describedby="status">
        <CustomStatusName person={profile} language="ru" descriptionId="status">
          Вера
        </CustomStatusName>
      </button>
      <CustomStatusDetail person={profile} language="ru" />
    </ProfileCardSettings>,
  );
  const author = screen.getByRole("button", { name: "Вера" });
  author.focus();
  const activeUntil = Date.parse("2026-12-06T21:00:01Z");
  act(() =>
    profiles.observeStatus(id, 7, {
      emoji: "eye",
      text: "На дежурстве",
      expiresAt: activeUntil,
    }),
  );
  expect(
    view.container
      .querySelector(".custom-user-status-mark")
      ?.getAttribute("data-tooltip"),
  ).toBe("На дежурстве\nДо завтра, 00:00");
  expect(
    screen.getByText("До завтра, 00:00", { selector: "time" }),
  ).toBeTruthy();
  act(() => profiles.observeStatus(id, 6, null));
  expect(
    view.container.querySelector(".custom-user-status-mark"),
  ).not.toBeNull();
  act(() => vi.advanceTimersByTime(2000));
  expect(view.container.querySelector(".custom-user-status-mark")).toBeNull();
  expect(screen.queryByText("На дежурстве")).toBeNull();
  expect(document.activeElement).toBe(author);
  act(() =>
    profiles.observeStatus(id, 8, {
      emoji: "eye",
      text: "На связи",
      expiresAt: null,
    }),
  );
  expect(screen.getByText("На связи", { selector: "bdi" })).toBeTruthy();
  act(() => profiles.observeStatus(id, 9, null));
  expect(screen.queryByText("На связи")).toBeNull();
});
