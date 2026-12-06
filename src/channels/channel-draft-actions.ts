import type { TeamWorkspace } from "../entry/AccountTeamWindow.tsx";
import type { savedChannelPermissions } from "../mattermost/channel-permissions.ts";
import type { TeamSidebar } from "../mattermost/team-sidebar.ts";
import { resolveComposerSubmission } from "./composer-submission.ts";
import { resolvePendingCommand } from "./resolve-pending-command.ts";
import {
  type ReactionThread,
  submitChannelReaction,
} from "./submit-channel-reaction.ts";
import {
  type OpenCommandSearch,
  submitVisibleCommand,
} from "./submit-visible-command.ts";
import type { LeaveCommand } from "./use-composer-leave.tsx";
import type { DraftSendContext } from "./use-draft-send.ts";

export function channelDraftActions(
  { connection, team, userId, policy, sessionIssue }: TeamWorkspace,
  channel: TeamSidebar["data"]["channels"][number],
  permission: ReturnType<typeof savedChannelPermissions>,
  collapsedThreads: boolean | null,
  openSearch: OpenCommandSearch,
  leave: LeaveCommand,
  thread?: ReactionThread & { signal?: AbortSignal },
  acceptedReply?: DraftSendContext["acceptedReply"],
): DraftSendContext {
  return {
    acceptedReply,
    signal: thread?.signal,
    post: {
      account: connection,
      channel,
      team: channel.kind === "D" || channel.kind === "G" ? null : team,
      settings: policy.server.value?.mentions,
      channelPermission: permission(channel, "use_channel_mentions"),
      groupPermission: permission(channel, "use_group_mentions"),
    },
    resolveAttempt: (place, revision, action) =>
      resolvePendingCommand(
        connection,
        { ...place, teamId: team.id },
        revision,
        action,
      ),
    route: (message, signal, hasAttachments) =>
      resolveComposerSubmission(
        { message, hasAttachments, scheduled: false },
        connection,
        signal,
      ),
    performOther: async (route, draft, signal) => {
      if (route.kind === "blockedReaction" || route.kind === "blockedCommand")
        return route;
      if (route.kind === "reaction") {
        const answer = await submitChannelReaction(
          {
            account: connection,
            channelId: channel.id,
            userId,
            collapsedThreads,
            thread,
            archived: Boolean(channel.deleteAt),
            add: permission(channel, "add_reaction"),
            remove: permission(channel, "remove_reaction"),
            uniqueLimit: policy.server.value?.uniqueReactionLimit,
          },
          route,
          draft,
          signal,
        );
        return { kind: "reaction", answer, emoji: route.emoji };
      }
      return submitVisibleCommand(
        connection,
        { ...draft.location, teamId: team.id },
        draft,
        signal,
        () => sessionIssue("unauthorized"),
        openSearch,
        leave,
      );
    },
  };
}
