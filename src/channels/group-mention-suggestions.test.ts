import { expect, test } from "vitest";
import { Configuration } from "../../vendor/mattermost/index.js";
import { accountMentionGroups } from "../mattermost/mention-group-reads.ts";
import { readSuggestedMentionGroups } from "./group-mention-audience.ts";

const id = (n: number) => String(n).padStart(26, "a");
const channel = { id: id(1), groupConstrained: false };
const team = { id: id(2), groupConstrained: false };
const policy = { canMentionGroups: true, ldapGroups: true, customGroups: true };
const group = (
  index: number,
  name: string,
  source = "custom",
  extra: Record<string, unknown> = {},
) => ({
  id: id(index),
  name,
  display_name: `Группа ${name}`,
  source,
  allow_reference: true,
  delete_at: 0,
  ...extra,
});

function fixture(reply: (url: URL) => unknown) {
  const urls: URL[] = [];
  const config = new Configuration({
    basePath: "https://chat.example.org",
    fetchApi: async (input) => {
      const url = new URL(String(input));
      urls.push(url);
      return Response.json(reply(url));
    },
  });
  return { account: accountMentionGroups(config, (fn) => fn()), urls };
}

test("an open channel searches the directory for the typed prefix and keeps only referenceable groups", async () => {
  const { account, urls } = fixture((url) => {
    expect(url.pathname).toBe("/api/v4/groups");
    expect(url.searchParams.get("q")).toBe("de");
    expect(url.searchParams.get("filter_allow_reference")).toBe("true");
    return [
      group(3, "design"),
      group(4, "devops", "ldap"),
      group(5, "deleted", "custom", { delete_at: 5 }),
      group(6, "hidden", "custom", { allow_reference: false }),
      group(7, "plugin", "plugin_okta"),
    ];
  });
  await expect(
    readSuggestedMentionGroups(account, channel, team, "De", policy),
  ).resolves.toEqual([
    { id: id(3), name: "design", displayName: "Группа design" },
    { id: id(4), name: "devops", displayName: "Группа devops" },
    { id: id(7), name: "plugin", displayName: "Группа plugin" },
  ]);
  expect(urls).toHaveLength(1);

  const customOnly = fixture(() => [
    group(3, "design"),
    group(4, "devops", "ldap"),
  ]);
  await expect(
    readSuggestedMentionGroups(customOnly.account, channel, team, "de", {
      ...policy,
      ldapGroups: false,
    }),
  ).resolves.toEqual([
    { id: id(3), name: "design", displayName: "Группа design" },
  ]);
});

test("a constrained channel offers synced groups only from its own association", async () => {
  const constrained = { ...channel, groupConstrained: true };
  const { account, urls } = fixture((url) => {
    if (url.pathname.endsWith("/groups_by_channels"))
      return {
        groups: {
          [constrained.id]: [group(8, "ops", "ldap")],
          [id(9)]: [group(10, "elsewhere", "ldap")],
        },
      };
    return [group(3, "design"), group(4, "devops", "ldap")];
  });
  const rows = await readSuggestedMentionGroups(
    account,
    constrained,
    team,
    "",
    policy,
  );
  expect(rows.map(({ name }) => name).sort()).toEqual(["design", "ops"]);
  expect(urls.map(({ pathname }) => pathname).sort()).toEqual([
    "/api/v4/groups",
    `/api/v4/teams/${team.id}/groups_by_channels`,
  ]);

  const teamOnly = fixture((url) => {
    if (url.pathname === `/api/v4/teams/${team.id}/groups`)
      return { groups: [group(11, "team-sync", "ldap")], total_group_count: 1 };
    return [group(4, "devops", "ldap")];
  });
  await expect(
    readSuggestedMentionGroups(
      teamOnly.account,
      channel,
      { ...team, groupConstrained: true },
      "",
      policy,
    ),
  ).resolves.toEqual([
    { id: id(11), name: "team-sync", displayName: "Группа team-sync" },
  ]);
});

test("an unknown constraint or a missing permission offers no group and reads nothing", async () => {
  const { account, urls } = fixture(() => {
    throw Error("No group read expected.");
  });
  await expect(
    readSuggestedMentionGroups(account, { id: channel.id }, team, "", policy),
  ).resolves.toEqual([]);
  await expect(
    readSuggestedMentionGroups(account, channel, { id: team.id }, "", policy),
  ).resolves.toEqual([]);
  await expect(
    readSuggestedMentionGroups(account, channel, team, "", {
      ...policy,
      canMentionGroups: false,
    }),
  ).resolves.toEqual([]);
  expect(urls).toEqual([]);
});
