import { expect, test } from "vitest";
import { desktopNotificationSound } from "../mattermost/desktop-notification-sound.ts";
import { ChannelNotificationForm } from "./channel-notification-form.ts";

test("group mentions expand only when inherited, each device keeps its source", () => {
  const account = {
    desktop: "mention",
    push: "mention",
    pushThreads: "mention",
  };
  const source = { account, channel: { push: "mention", pushThreads: "all" } };
  const form = new ChannelNotificationForm("G", source);
  expect(form.section("desktop")).toEqual({
    level: { value: "all", account: "all", inherited: true },
    threads: { value: "mention", account: "mention", inherited: true },
  });
  expect(form.section("push")).toEqual({
    level: { value: "mention", account: "all", inherited: false },
    threads: { value: "all", account: "mention", inherited: false },
  });
  expect(
    new ChannelNotificationForm("P", source).section("desktop").level.value,
  ).toBe("mention");
  form.setLevel("push", "all", true);
  expect(form.changes).toEqual({ push: "default" });
  form.setLevel("push", "mention", true);
  expect(form.changes).toEqual({});
});

test("a matching override survives edits to another field until explicitly reset", () => {
  const form = new ChannelNotificationForm("O", {
    account: { desktop: "mention", push: "none" },
    channel: {
      desktop: "mention",
      push: "next-version-level",
      desktopThreads: "all",
      email: "future",
    },
  });
  expect(form.section("desktop").level).toEqual({
    value: "mention",
    account: "mention",
    inherited: false,
  });
  form.setFollowThreads(true);
  expect(form.followThreads).toBe(true);
  expect(form.changes).toEqual({ channelAutoFollowThreads: "on" });
  form.resetSection("desktop", true);
  expect(form.changes).toEqual({
    desktop: "default",
    desktopThreads: "default",
    channelAutoFollowThreads: "on",
  });
  expect(form.section("push").level.value).toBe("next-version-level");
});

test("mute keeps levels, reply preferences and explicit broadcast decisions", () => {
  const source = {
    account: {},
    channel: { desktop: "none", pushThreads: "mention" },
  };
  const form = new ChannelNotificationForm("O", source);
  expect(form.ignoreMentions).toEqual({
    blocked: false,
    inherited: true,
    value: false,
  });
  form.setMuted(true);
  expect(form.ignoreMentions.value).toBe(true);
  form.setIgnoreMentions(false);
  expect(form.ignoreMentions.value).toBe(false);
  expect(form.changes).toEqual({
    markUnread: "mention",
    ignoreChannelMentions: "off",
  });
  form.setIgnoreMentions(true);
  form.setMuted(false);
  expect(form.changes).toEqual({});
  const blocked = new ChannelNotificationForm("P", {
    account: { channel: "false" },
    channel: { ignoreChannelMentions: "off" },
  });
  blocked.setIgnoreMentions(false);
  expect(blocked.ignoreMentions).toMatchObject({ blocked: true, value: true });
  expect(blocked.changes).toEqual({});
});

test("desktop sound keeps the stored melody when silenced, reset leaves phone alone", () => {
  const source = {
    account: { desktopNotificationSound: "Hello", desktopSound: "true" },
    channel: { desktopNotificationSound: "Crackle", push: "none" },
  };
  const form = new ChannelNotificationForm("O", source);
  expect(form.sound).toEqual({
    value: "Crackle",
    account: "Hello",
    inherited: false,
  });
  form.setSound("Ripple");
  expect(form.changes).toEqual({
    desktopNotificationSound: "Ripple",
    desktopSound: "on",
  });
  form.setSound("off");
  expect(form.changes).toEqual({ desktopSound: "off" });
  expect(form.sound.value).toBe("off");
  form.resetSection("push", true);
  expect(form.sound.value).toBe("off");
  form.resetSection("desktop", true);
  expect(form.sound).toEqual({
    value: "Hello",
    account: "Hello",
    inherited: true,
  });
  expect(form.changes).toEqual({
    push: "default",
    desktopNotificationSound: "default",
  });
  expect(source.channel).toEqual({
    desktopNotificationSound: "Crackle",
    push: "none",
  });
});

test("a silent account, missing settings and reopening honor each source", () => {
  const source = {
    account: { desktopSound: "false", desktop: "none" },
    channel: {},
  };
  const form = new ChannelNotificationForm("P", source);
  expect(form.sound).toEqual({ value: "off", account: "off", inherited: true });
  form.setSound("Down");
  expect(form.sound.value).toBe("Down");
  form.setSound("off");
  expect(form.changes).toEqual({});
  form.setLevel("desktop", "all", true);
  source.account.desktop = "mention";
  expect(form.section("desktop").level.account).toBe("none");
  const reopened = new ChannelNotificationForm("P", source);
  expect(reopened.section("desktop").level.value).toBe("mention");
  expect(reopened.changes).toEqual({});
  expect(reopened.section("push").level.value).toBe("all");
});

test.each([undefined, "", "default"])(
  "an inherited account melody %j resolves to Bing",
  (desktopNotificationSound) => {
    const form = new ChannelNotificationForm("O", {
      account: { desktopNotificationSound },
      channel: {},
    });
    expect(form.sound).toEqual({
      value: "Bing",
      account: "Bing",
      inherited: true,
    });
    expect(form.changes).toEqual({});
  },
);

test("enabled mode and melody inherit independently", () => {
  const form = new ChannelNotificationForm("O", {
    account: { desktopSound: "false", desktopNotificationSound: "Hello" },
    channel: { desktopSound: "on", desktopNotificationSound: "" },
  });
  expect(form.sound).toEqual({
    value: "Hello",
    account: "off",
    inherited: false,
  });
  form.resetSection("desktop", true);
  expect(form.sound).toEqual({ value: "off", account: "off", inherited: true });
  expect(form.changes).toEqual({ desktopSound: "default" });
});

test("reverting to an inherited melody leaves empty saved fields untouched", () => {
  const form = new ChannelNotificationForm("O", {
    account: { desktopSound: "true", desktopNotificationSound: "Hello" },
    channel: { desktopSound: "", desktopNotificationSound: "" },
  });
  form.setSound("Ripple");
  form.setSound("Hello");
  expect(form.sound.inherited).toBe(true);
  expect(form.changes).toEqual({});
});

test("disabling playback keeps the stored melody in the resolved settings", () => {
  expect(
    desktopNotificationSound(
      { desktopSound: "true", desktopNotificationSound: "Hello" },
      { desktopSound: "off", desktopNotificationSound: "Legacy tone" },
    ),
  ).toEqual({
    enabled: false,
    melody: "Legacy tone",
    account: { enabled: true, melody: "Hello" },
    inherited: false,
  });
});

test("an inherited level ignores the saved reply flag in both polarities", () => {
  const form = new ChannelNotificationForm("O", {
    account: {
      desktop: "mention",
      push: "mention",
      desktopThreads: "all",
      pushThreads: "mention",
    },
    channel: { desktopThreads: "mention", pushThreads: "all" },
  });
  expect(form.replies("desktop")).toMatchObject({
    checked: true,
    saved: "mention",
    state: "ignored",
    mismatch: true,
  });
  expect(form.replies("push")).toMatchObject({
    checked: false,
    saved: "all",
    state: "ignored",
    mismatch: true,
  });
  form.resetSection("desktop", true);
  expect(form.replies("desktop")).toMatchObject({
    checked: true,
    state: "default",
    mismatch: false,
  });
  expect(form.changes).toEqual({ desktopThreads: "default" });
});

test("toggling replies under an inherited level pins the level explicitly", () => {
  const form = new ChannelNotificationForm("P", {
    account: { push: "mention", pushThreads: "mention" },
    channel: { pushThreads: "all", email: "future" },
  });
  form.setThreads("push", "all");
  expect(form.changes).toEqual({ push: "mention" });
  expect(form.section("push").level.inherited).toBe(false);
  expect(form.replies("push")).toMatchObject({ checked: true, state: "own" });
  form.setLevel("push", "mention", true);
  expect(form.changes).toEqual({ pushThreads: "default" });
});

test("an own level reads default replies as off and stores them explicitly", () => {
  const form = new ChannelNotificationForm("O", {
    account: { push: "all", pushThreads: "all" },
    channel: { push: "mention", pushThreads: "default" },
  });
  expect(form.replies("push")).toMatchObject({
    checked: false,
    state: "unsetOwn",
    mismatch: true,
  });
  form.setThreads("push", "all");
  expect(form.changes).toEqual({ pushThreads: "all" });
  const fresh = new ChannelNotificationForm("O", {
    account: { push: "all", pushThreads: "all" },
    channel: {},
  });
  fresh.setLevel("push", "mention", true);
  expect(fresh.changes).toEqual({ push: "mention", pushThreads: "all" });
  expect(fresh.replies("push")).toMatchObject({ checked: true, state: "own" });
  fresh.setLevel("push", "all", true);
  expect(fresh.changes).toEqual({});
});

test("a desktop account without replies blocks the channel; mobile does not", () => {
  const form = new ChannelNotificationForm("O", {
    account: {
      desktop: "mention",
      push: "mention",
      desktopThreads: "mention",
      pushThreads: "mention",
    },
    channel: { desktopThreads: "all", pushThreads: "all" },
  });
  expect(form.replies("desktop")).toMatchObject({
    checked: false,
    locked: true,
    state: "lockedSaved",
    mismatch: true,
  });
  form.setThreads("desktop", "all");
  expect(form.changes).toEqual({});
  form.resetSection("desktop", true);
  expect(form.replies("desktop")).toMatchObject({
    locked: true,
    state: "locked",
    mismatch: false,
  });
  expect(form.replies("push")).toMatchObject({
    locked: false,
    state: "ignored",
  });
  const own = new ChannelNotificationForm("O", {
    account: { desktop: "all", desktopThreads: "mention" },
    channel: { desktop: "mention", desktopThreads: "all" },
  });
  expect(own.replies("desktop")).toMatchObject({
    checked: false,
    state: "lockedSaved",
  });
  const missing = new ChannelNotificationForm("O", {
    account: { desktop: "all" },
    channel: { desktop: "mention", desktopThreads: "all" },
  });
  expect(missing.replies("desktop")).toMatchObject({
    checked: true,
    locked: false,
    state: "own",
  });
});

test("group conversations keep stored reply flags when the level changes", () => {
  const form = new ChannelNotificationForm("G", {
    account: { push: "all", pushThreads: "all" },
    channel: { push: "none", pushThreads: "mention" },
  });
  form.setLevel("push", "mention", true);
  expect(form.changes).toEqual({ push: "mention" });
  form.setLevel("push", "all", true);
  expect(form.changes).toEqual({ push: "default" });
});
