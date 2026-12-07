import { expect, test } from "vitest";
import {
  accountProfilesFor,
  beginOwnProfileEdit,
  createWarmAuthorProfiles,
} from "./account-profile-observations.ts";
import { channelProfile } from "./channel-profiles.ts";
import { customUserStatus } from "./custom-user-status.ts";
import { workspaceServerPolicy } from "./workspace-preferences.ts";

const id = "v".repeat(26);
const wire = {
  emoji: "eye",
  text: "На дежурстве",
  duration: "date_and_time",
  expires_at: "2026-12-07T09:00:00+03:00",
};

test("reads Mattermost's signed profile prop and respects the server feature switch", () => {
  const profile = {
    id,
    username: "vera",
    props: { customStatus: JSON.stringify(wire) },
  };
  expect(channelProfile(profile).customStatus?.status).toEqual({
    emoji: "eye",
    text: "На дежурстве",
    expiresAt: Date.UTC(2026, 11, 7, 6),
  });
  expect(
    channelProfile({ ...profile, isBot: true }).customStatus,
  ).toBeUndefined();
  expect(
    channelProfile({ ...profile, deleteAt: 1 }).customStatus,
  ).toBeUndefined();
  expect(
    workspaceServerPolicy({ EnableCustomUserStatuses: "true" }, {})
      .customUserStatusesEnabled,
  ).toBe(true);
  expect(
    workspaceServerPolicy({ EnableCustomUserStatuses: "false" }, {})
      .customUserStatusesEnabled,
  ).toBeUndefined();
});

test("supports a lasting emoji and isolates malformed statuses from the profile", () => {
  expect(
    customUserStatus(
      JSON.stringify({
        emoji: "night-shift",
        duration: "",
        expires_at: "0001-01-01T00:00:00Z",
      }),
    ),
  ).toEqual({ emoji: "night-shift", text: "", expiresAt: null });
  expect(customUserStatus(JSON.stringify({ text: "Focusing" }))).toEqual({
    emoji: "speech_balloon",
    text: "Focusing",
    expiresAt: null,
  });
  for (const value of [
    "",
    "{ invalid",
    JSON.stringify({ ...wire, expires_at: "bad" }),
  ]) {
    const profile = channelProfile({
      id,
      username: "vera",
      props: { customStatus: value },
    });
    expect(profile.username).toBe("vera");
    expect(profile.customStatus?.status).toBeNull();
  }
});

test("keeps a clear that arrives during the first signed profile read", () => {
  const profiles = createWarmAuthorProfiles();
  const read = profiles.begin([id]);
  profiles.observeStatus(id, 11, null);
  const earlier = channelProfile({
    id,
    username: "vera",
    updateAt: 10,
    props: { customStatus: JSON.stringify({ emoji: "eye", text: "On duty" }) },
  });
  read.publish([id], () => earlier, "server");
  read.stop();
  expect(profiles.statusFor(earlier)).toBeNull();
  profiles.observeStatus(id, 12, {
    emoji: "house",
    text: "Remote",
    expiresAt: null,
  });
  expect(profiles.statusFor(earlier)?.text).toBe("Remote");
});

test("editing the account holder's name keeps the revision of the last observed status", () => {
  const lifetime = new AbortController().signal;
  const profiles = accountProfilesFor(lifetime);
  const earlier = channelProfile({
    id,
    username: "vera",
    updateAt: 10,
    props: { customStatus: JSON.stringify({ emoji: "eye", text: "On duty" }) },
  });
  const read = profiles.begin([id]);
  read.publish([id], () => earlier, "server");
  read.stop();
  expect(profiles.statusFor(earlier)?.text).toBe("On duty");
  profiles.observeStatus(id, 11, null);
  const edit = beginOwnProfileEdit(lifetime, id);
  edit.confirm({
    updateAt: 12,
    values: {
      firstName: "Вера",
      lastName: null,
      nickname: null,
      position: null,
    },
  });
  const edited = profiles.observed(id);
  expect(edited?.updateAt).toBe(12);
  expect(edited?.customStatus?.updateAt).toBe(10);
  expect(edited && profiles.statusFor(edited)).toBeNull();
});
