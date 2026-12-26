import type { TeamWorkspace } from "../entry/AccountTeamWindow.tsx";
import type { savedChannelPermissions } from "../mattermost/channel-permissions.ts";
import type { TeamSidebar } from "../mattermost/team-sidebar.ts";
import type { ComposerMentionSource } from "./use-composer-mention-choices.ts";

/** The signed channel scope, group policy and mention permissions for @ suggestions. */
export function composerMentionSource(
  {
    connection,
    userId,
    team,
    policy,
  }: Pick<TeamWorkspace, "connection" | "userId" | "team" | "policy">,
  channel: TeamSidebar["data"]["channels"][number],
  permission: ReturnType<typeof savedChannelPermissions>,
  joined: TeamSidebar["data"]["channels"],
): ComposerMentionSource {
  const settings = policy.server.value?.mentions;
  const personal = channel.kind === "D" || channel.kind === "G";
  return {
    teamId: team.id,
    userId,
    account: connection,
    channel: { id: channel.id, groupConstrained: channel.groupConstrained },
    team: personal
      ? null
      : { id: team.id, groupConstrained: team.groupConstrained },
    groups: settings && {
      ldapGroups: Boolean(settings.ldapGroups),
      customGroups: Boolean(settings.customGroups),
    },
    channelPermission: permission(channel, "use_channel_mentions"),
    groupPermission: permission(channel, "use_group_mentions"),
    presence: policy.server.value?.userStatusesEnabled
      ? connection.presence
      : undefined,
    channels: {
      joined,
      search: connection.searchChannelDirectory,
      canSearch: permission("team", "list_team_channels") === "allowed",
      delayed: policy.server.value?.delayChannelAutocomplete === true,
      archives: policy.server.value?.search?.archivedChannels === true,
    },
  };
}
