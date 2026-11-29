import type { openAccountRestConnection } from "../mattermost/native-rest.ts";
import { inspectPostTarget } from "./inspect-post-target.ts";
import type { ConversationLinkScope } from "./named-channel-navigation.ts";

type Account = Parameters<typeof inspectPostTarget>[0] &
  Pick<
    Awaited<ReturnType<typeof openAccountRestConnection>>,
    "readGroupLinkDestination"
  >;

const unavailable = { kind: "unavailable" } as const;
const changed = { kind: "destinationChanged" } as const;

export function groupConversationNavigation(
  account: Account,
  teamName: string,
  groupName: string,
  postId: string | null,
  scope: ConversationLinkScope,
  knownId?: string,
) {
  async function inspectDestination(signal: AbortSignal) {
    signal.throwIfAborted();
    if (
      (scope.personalKind !== undefined && scope.personalKind !== "G") ||
      (scope.channel &&
        (scope.channel.type !== "G" ||
          (knownId !== undefined && scope.channel.id !== knownId)))
    )
      return changed;
    scope.personalKind = "G";
    const destination = await account.readGroupLinkDestination(
      teamName,
      groupName,
      scope.channel?.id ?? knownId,
      signal,
    );
    signal.throwIfAborted();
    if (destination.kind === "unavailable") return destination;
    if (scope.teamId !== undefined && destination.team.id !== scope.teamId)
      return changed;
    scope.teamId = destination.team.id;
    if (destination.kind === "join-team")
      return postId === null && !scope.channel
        ? ({ kind: "joinTeam", team: destination.team, channel: null } as const)
        : unavailable;

    const { team, channelId } = destination;
    scope.channel = { id: channelId, type: "G" };
    if (postId === null)
      return { kind: "channelReady", teamId: team.id, channelId } as const;
    return inspectPostTarget(
      account,
      {
        kind: "post",
        id: postId,
        namedChannel: { kind: "G", channelId },
      },
      team.id,
      signal,
    );
  }
  return { kind: "group" as const, groupName, postId, inspectDestination };
}
