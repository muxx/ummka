import type { TeamSidebar } from "../mattermost/team-sidebar.ts";
import { channelLeaveAction } from "./channel-leave-action.ts";
import type { SidebarCommandContext } from "./SidebarCommands.tsx";
import { previewChannel, verifyChannelMute } from "./use-sidebar-actions.ts";

export function channelMenuCommands(
  { actions, connection, team, online, sessionIssue }: SidebarCommandContext,
  channel: TeamSidebar["data"]["channels"][number],
) {
  const { id, muted } = channel;
  const teamChannel = channel.kind === "O" || channel.kind === "P";
  const muteKeys = [`mute:${id}`];
  const muteDisabled = !online || Boolean(actions.blocked(muteKeys));
  const pending = actions.blocked([`leave:${id}`]);
  const canLeave =
    teamChannel && channel.name !== "town-square" && !channel.groupConstrained;
  return {
    id,
    mute: {
      muted,
      disabled: muteDisabled,
      activate: (onVerified?: () => void) =>
        !muteDisabled &&
        actions.run({
          target: teamChannel ? "team" : "conversation",
          keys: muteKeys,
          feedbackScope: teamChannel ? "account" : undefined,
          preview: previewChannel(id, { muted: !muted }),
          write: (signal) =>
            connection.updateChannelNotifications(
              id,
              { markUnread: muted ? "all" : "mention" },
              signal,
            ),
          verify: teamChannel ? verifyChannelMute(id, !muted) : undefined,
          onVerified,
        }),
    },
    leave: canLeave
      ? {
          privateChannel: channel.kind === "P",
          pending,
          needsCheck: pending?.phase === "retry",
          disabled: !online || Boolean(pending && pending.phase !== "retry"),
          activate() {
            if (!online) return false;
            if (pending?.phase === "retry") {
              actions.retry(pending);
              return true;
            }
            return actions.run({
              ...channelLeaveAction(connection, team.id, id, sessionIssue),
              feedbackScope: "account",
            });
          },
        }
      : undefined,
  };
}
