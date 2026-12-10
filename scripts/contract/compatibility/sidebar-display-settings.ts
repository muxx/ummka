import assert from "node:assert/strict";
import { writeAccountDisplaySetting } from "../../../src/mattermost/account-display-setting.ts";
import { readOwnNotificationSettings } from "../../../src/mattermost/channel-notifications.ts";
import { indexChannelProfiles } from "../../../src/mattermost/channel-profiles.ts";
import {
  loadAccountDirectory,
  loadTeamDirectory,
  readOwnPreferences,
} from "../../../src/mattermost/navigation-data.ts";
import { readOwnAccountSecurity } from "../../../src/mattermost/own-account-security.ts";
import {
  type SidebarDisplaySetting,
  updateSidebarDisplaySetting,
} from "../../../src/mattermost/sidebar-display-settings.ts";
import { visibleSidebar } from "../../../src/mattermost/sidebar-rows.ts";
import { projectTeamSidebar } from "../../../src/mattermost/team-sidebar.ts";
import {
  sidebarPreferences,
  workspacePreferences,
} from "../../../src/mattermost/workspace-preferences.ts";
import {
  type Configuration,
  type Preference,
  PreferencesApi,
} from "../../../vendor/mattermost/index.js";

const me = { userId: "me" };
const legacy = "";
const limit = "limit_visible_dms_gms";
const unreads = "show_unread_section";
const preference = (userId: string, name: string, value: string) => ({
  userId,
  category: "sidebar_settings",
  name,
  value,
});
const rowsByKey = (rows: Preference[]) =>
  new Map(rows.map((row) => [JSON.stringify([row.category, row.name]), row]));
const displayClockAndReactions = (
  userId: string,
  military: boolean,
  quick: boolean,
) =>
  [
    { name: "use_military_time", value: String(military) },
    { name: "one_click_reactions_enabled", value: String(quick) },
  ].map((row) => ({ ...row, userId, category: "display_settings" }));

export async function checkSidebarDisplaySettings(
  owner: { write: Configuration; read: Configuration; id: string },
  peer: { config: Configuration; id: string },
  teamIds: string[],
  groupId: string,
  version: string,
) {
  const ownApi = new PreferencesApi(owner.write);
  const peerApi = new PreferencesApi(peer.config);
  const snapshot = projectTeamSidebar(
    await loadTeamDirectory(owner.read, owner.id, teamIds[0]),
  );
  const group = snapshot.channels.find((channel) => channel.id === groupId);
  const category = snapshot.categories.find(
    (row) => row.kind === "direct_messages",
  );
  assert.ok(group && category);
  const channels = Array.from({ length: 42 }, (_, position) => ({
    ...group,
    id: String(position).padStart(26, "0"),
    lastViewedAt: position,
    muted: false,
    totalMsgCount: 1,
    msgCount: position === 0 || position > 12 ? 1 : 0,
    mentionCount: 0,
  }));
  const current = channels[0].id;
  const unread = new Set(channels.slice(1, 13).map((channel) => channel.id));
  const catalog = {
    data: {
      channels,
      categories: [
        {
          ...category,
          sorting: "manual",
          collapsed: false,
          channelIds: channels.map((channel) => channel.id),
        },
      ],
    },
    selectedChannel: current,
  };
  const fixture = [
    preference(owner.id, legacy, '{"unreads_at_top":"true"}'),
    preference(owner.id, limit, "18"),
    ...displayClockAndReactions(owner.id, true, false),
    ...channels.map(({ id }) => ({
      userId: owner.id,
      category: "group_channel_show",
      name: id,
      value: "true",
    })),
  ];
  const writtenKeys = [
    ["advanced_settings", "send_on_ctrl_enter"],
    ["advanced_settings", "code_block_ctrl_enter"],
    ["display_settings", "name_format"],
    ["display_settings", "collapse_previews"],
    ["display_settings", "link_previews"],
    ["display_settings", "availability_status_on_posts"],
    ["display_settings", "click_to_reply"],
    ["display_settings", "render_emoticons_as_emoji"],
  ].map(([category, name]) => ({
    userId: owner.id,
    category,
    name,
    value: "",
  }));
  const peerFixture = [
    preference(peer.id, limit, "40"),
    preference(peer.id, unreads, "false"),
    ...displayClockAndReactions(peer.id, false, true),
  ];
  const notifications = await readOwnNotificationSettings(owner.read, owner.id);
  assert.equal(typeof notifications.desktop, "string");
  const security = await readOwnAccountSecurity(owner.read, owner.id);
  assert.equal(security.signIn, "email");
  const ownBefore = await readOwnPreferences(owner.read, owner.id);
  const peerBefore = await readOwnPreferences(peer.config, peer.id);
  async function restore(
    api: PreferencesApi,
    before: Preference[],
    changed: Preference[],
  ) {
    const initial = rowsByKey(before);
    const keys = rowsByKey(changed);
    const remove = [...keys]
      .filter(([key]) => !initial.has(key))
      .map(([, row]) => row);
    const replace = [...initial]
      .filter(([key]) => keys.has(key))
      .map(([, row]) => row);
    if (remove.length)
      await api.deletePreferences({ ...me, preference: remove });
    if (replace.length)
      await api.updatePreferences({ ...me, preference: replace });
  }
  function project(
    rows: Preference[],
    expectedLimit: number,
    separate: boolean,
  ) {
    const policy = workspacePreferences(
      owner.id,
      rows,
      { ExperimentalGroupUnreadChannels: "default_off" },
      {},
    );
    assert.equal(policy.limit, expectedLimit);
    assert.equal(policy.separateUnreads, separate);
    for (const compact of [true, false]) {
      const sections = visibleSidebar(catalog, {
        userId: owner.id,
        preferences: policy,
        profiles: indexChannelProfiles([]),
        locale: "en",
        compact,
      });
      assert.deepEqual(
        sections.map((section) => section.kind),
        separate ? ["unreads", "direct_messages"] : ["direct_messages"],
      );
      const rows = sections.flatMap((section) => section.rows);
      assert.equal(rows.length, Math.max(expectedLimit, 13));
      assert.deepEqual(
        rows.filter((row) => row.current).map((row) => row.id),
        [current],
      );
      assert.deepEqual(
        new Set(rows.filter((row) => row.unread).map((row) => row.id)),
        unread,
      );
      if (separate)
        assert.deepEqual(
          new Set(sections[0].rows.map((row) => row.id)),
          unread,
        );
    }
  }
  const readDisplay = (rows: Preference[], userId: string) =>
    sidebarPreferences(userId, rows).display;
  const defaultDisplay = {
    useMilitaryTime: false,
    oneClickReactionsEnabled: true,
  };
  try {
    await ownApi.deletePreferences({
      ...me,
      preference: [preference(owner.id, unreads, "")],
    });
    await ownApi.updatePreferences({ ...me, preference: fixture });
    await peerApi.updatePreferences({ ...me, preference: peerFixture });
    const other = rowsByKey(await readOwnPreferences(peer.config, peer.id));
    const directory = await loadAccountDirectory(owner.read, owner.id);
    assert.deepEqual(readDisplay(directory.preferences, owner.id), {
      useMilitaryTime: true,
      oneClickReactionsEnabled: false,
    });
    assert.deepEqual(readDisplay([...other.values()], peer.id), defaultDisplay);
    for (const teamId of teamIds)
      assert.ok(directory.teams.some(({ team }) => team.id === teamId));
    project(directory.preferences, 18, true);
    const expected = rowsByKey(directory.preferences);
    async function change(
      setting: SidebarDisplaySetting,
      key: string,
      value: string,
    ) {
      assert.equal(
        await updateSidebarDisplaySetting(owner.write, owner.id, setting),
        "confirmed",
      );
      const row = preference(owner.id, key, value);
      expected.set(JSON.stringify([row.category, row.name]), row);
      const read = await readOwnPreferences(owner.read, owner.id);
      assert.deepEqual(rowsByKey(read), expected);
      assert.deepEqual(
        rowsByKey(await readOwnPreferences(peer.config, peer.id)),
        other,
      );
      return read;
    }

    project(
      await change({ kind: "separateUnreads", value: false }, unreads, "false"),
      18,
      false,
    );
    for (const count of [10, 15, 20, 40] as const) {
      project(
        await change(
          { kind: "conversationLimit", value: count },
          limit,
          String(count),
        ),
        count,
        false,
      );
    }
    const grouped = await change(
      { kind: "separateUnreads", value: true },
      unreads,
      "true",
    );
    project(grouped, 40, true);
    assert.equal(sidebarPreferences(owner.id, grouped).separateUnreads, true);

    const reversed = displayClockAndReactions(owner.id, false, true);
    await ownApi.updatePreferences({ ...me, preference: reversed });
    const updated = await loadAccountDirectory(owner.read, owner.id);
    const updatedRows = rowsByKey(updated.preferences);
    for (const [key, row] of rowsByKey(reversed))
      assert.deepEqual(updatedRows.get(key), row);
    assert.deepEqual(
      readDisplay(updated.preferences, owner.id),
      defaultDisplay,
    );
    await ownApi.deletePreferences({ ...me, preference: reversed });
    const reset = await loadAccountDirectory(owner.read, owner.id);
    const resetRows = rowsByKey(reset.preferences);
    for (const key of rowsByKey(reversed).keys())
      assert.equal(resetRows.has(key), false);
    assert.deepEqual(readDisplay(reset.preferences, owner.id), defaultDisplay);
    for (const send of ["enter", "mod", "code"] as const) {
      await writeAccountDisplaySetting(owner.write, owner.id, {
        kind: "send",
        value: send,
      });
      const { composerKeys } = sidebarPreferences(
        owner.id,
        await readOwnPreferences(owner.read, owner.id),
      );
      assert.deepEqual(composerKeys, {
        sendOnCtrlEnter: send === "mod",
        codeBlockOnCtrlEnter: send !== "enter",
      });
    }
    for (const setting of [
      { kind: "clock", value: true },
      { kind: "quickReactions", value: false },
      { kind: "collapsePreviews", value: true },
      { kind: "linkPreviews", value: false },
      { kind: "nameFormat", value: "nickname_full_name" },
      { kind: "postPresence", value: false },
      { kind: "clickToReply", value: false },
      { kind: "renderEmoticons", value: false },
    ] as const)
      await writeAccountDisplaySetting(owner.write, owner.id, setting);
    const changedSettings = sidebarPreferences(
      owner.id,
      await readOwnPreferences(owner.read, owner.id),
    );
    assert.deepEqual(changedSettings.display, {
      useMilitaryTime: true,
      oneClickReactionsEnabled: false,
      collapsePreviews: true,
      linkPreviews: false,
      showPostPresence: false,
      clickToReply: false,
      renderEmoticons: false,
    });
    assert.equal(changedSettings.nameFormat, "nickname_full_name");
    for (const [kind, name, field] of [
      ["postPresence", "availability_status_on_posts", "showPostPresence"],
      ["clickToReply", "click_to_reply", "clickToReply"],
      ["renderEmoticons", "render_emoticons_as_emoji", "renderEmoticons"],
    ] as const) {
      for (const value of [false, true]) {
        await writeAccountDisplaySetting(owner.write, owner.id, {
          kind,
          value,
        });
        const preferences = await readOwnPreferences(owner.read, owner.id);
        assert.equal(
          rowsByKey(preferences).get(JSON.stringify(["display_settings", name]))
            ?.value,
          String(value),
        );
        assert.equal(
          sidebarPreferences(owner.id, preferences).display[field] !== false,
          value,
        );
      }
    }

    assert.deepEqual(
      rowsByKey(await readOwnPreferences(peer.config, peer.id)),
      other,
    );
  } finally {
    await restore(ownApi, ownBefore, [
      ...fixture,
      ...writtenKeys,
      preference(owner.id, unreads, ""),
    ]);
    await restore(peerApi, peerBefore, peerFixture);
  }
  console.log(
    `Mattermost ${version} verified signed sidebar display settings, each explicit clock and quick reaction value, confirmed defaults after deletion, and peer isolation.`,
  );
}
