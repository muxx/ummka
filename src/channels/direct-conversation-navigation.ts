import { ResponseError } from "../../vendor/mattermost/index.js";
import type { ConversationRecipientTarget } from "../mattermost/link-recipient.ts";
import { isMattermostId } from "../mattermost/model-fields.ts";
import type { openAccountRestConnection } from "../mattermost/native-rest.ts";
import { inspectPostTarget } from "./inspect-post-target.ts";
import type { ConversationLinkScope } from "./named-channel-navigation.ts";

type Account = Parameters<typeof inspectPostTarget>[0] &
  Pick<
    Awaited<ReturnType<typeof openAccountRestConnection>>,
    | "readLinkTeamDestination"
    | "readConversationRecipient"
    | "readTeamDirectory"
    | "openRecipientConversation"
  >;

const unavailable = { kind: "unavailable" } as const;
const changed = { kind: "destinationChanged" } as const;

export function directConversationNavigation(
  account: Account,
  userId: string,
  teamName: string,
  recipient: ConversationRecipientTarget,
  postId: string | null,
  scope: ConversationLinkScope,
  knownId?: string,
) {
  let creation: ReturnType<Account["openRecipientConversation"]> | undefined;

  const pair = (peer: string) => [userId, peer].sort().join("__");

  async function readRecipient(signal: AbortSignal) {
    const profile = await account.readConversationRecipient(recipient, signal);
    signal.throwIfAborted();
    if (!profile) return unavailable;
    if (
      !isMattermostId(profile.id) ||
      (recipient.kind === "user-id" && recipient.id !== profile.id)
    )
      throw TypeError("Unexpected Mattermost conversation recipient.");
    if (scope.recipientId !== undefined && scope.recipientId !== profile.id)
      return changed;
    scope.recipientId = profile.id;
    return { kind: "recipient", id: profile.id } as const;
  }

  async function readKnown(teamId: string, peer: string, signal: AbortSignal) {
    try {
      const directory = await account.readTeamDirectory(teamId, signal);
      signal.throwIfAborted();
      if (directory.teamId !== teamId)
        throw TypeError("Unexpected Mattermost team directory.");
      const matches = directory.channels.filter(
        ({ channel }) => channel.type === "D" && channel.name === pair(peer),
      );
      if (matches.length > 1)
        throw TypeError("Ambiguous Mattermost direct conversation.");
      const match = matches[0];
      if (!match) return { kind: "absent" } as const;
      const { channel, membership } = match;
      if (
        !isMattermostId(channel.id) ||
        channel.teamId !== "" ||
        channel.deleteAt !== 0 ||
        membership.userId !== userId ||
        membership.channelId !== channel.id
      )
        return unavailable;
      return { kind: "existing", id: channel.id } as const;
    } catch (error) {
      signal.throwIfAborted();
      if (
        !(error instanceof ResponseError) ||
        (error.response.status !== 403 && error.response.status !== 404)
      )
        throw error;
      void error.response.body?.cancel().catch(() => {});
      return unavailable;
    }
  }

  async function inspectDestination(signal: AbortSignal) {
    signal.throwIfAborted();
    if (
      !isMattermostId(userId) ||
      (knownId !== undefined && !isMattermostId(knownId))
    )
      throw TypeError("Invalid direct conversation address.");
    if (
      (scope.personalKind !== undefined && scope.personalKind !== "D") ||
      (scope.channel &&
        (scope.channel.type !== "D" ||
          (knownId !== undefined && scope.channel.id !== knownId)))
    )
      return changed;
    scope.personalKind = "D";
    const team = await account.readLinkTeamDestination(teamName, signal);
    signal.throwIfAborted();
    if (team.kind === "unavailable") return team;
    const { id: teamId } = team.team;
    if (scope.teamId !== undefined && scope.teamId !== teamId) return changed;
    scope.teamId = teamId;
    const expectedId = scope.channel?.id ?? knownId;

    if (postId !== null) {
      if (team.kind === "join-team") return unavailable;
      return inspectPostTarget(
        account,
        {
          kind: "post",
          id: postId,
          namedChannel: {
            kind: "D",
            channelId: expectedId,
            async verify(channelId) {
              const peer = await readRecipient(signal);
              if (peer.kind !== "recipient") return false;
              const known = await readKnown(teamId, peer.id, signal);
              if (known.kind !== "existing" || known.id !== channelId)
                return false;
              scope.channel = { type: "D", id: known.id };
              return true;
            },
          },
        },
        teamId,
        signal,
      );
    }
    const peer = await readRecipient(signal);
    if (peer.kind !== "recipient") return peer;
    if (team.kind === "join-team")
      return scope.channel
        ? unavailable
        : ({ kind: "joinTeam", team: team.team, channel: null } as const);

    const known = await readKnown(teamId, peer.id, signal);
    if (known.kind === "unavailable") return known;
    if (known.kind === "existing") {
      if (expectedId !== undefined && known.id !== expectedId) return changed;
      scope.channel = { type: "D", id: known.id };
      return { kind: "channelReady", teamId, channelId: known.id } as const;
    }
    if (expectedId !== undefined) return unavailable;

    // Each delivery attempt may start only one write. An explicit retry resolves the directory first.
    creation ??= account.openRecipientConversation([peer.id], signal);
    const result = await creation;
    signal.throwIfAborted();
    if (result.kind !== "applied")
      return { kind: "directFailed", result } as const;
    if (result.channelKind !== "D" || !isMattermostId(result.channelId))
      return { kind: "directFailed", result: { kind: "unconfirmed" } } as const;
    scope.channel = { type: "D", id: result.channelId };
    return {
      kind: "channelReady",
      teamId,
      channelId: result.channelId,
    } as const;
  }

  return {
    kind: "direct" as const,
    postId,
    inspectDestination,
    matchesRoom(room: { name: string; kind: string; deleteAt: number }) {
      return (
        scope.recipientId !== undefined &&
        room.kind === "D" &&
        room.deleteAt === 0 &&
        room.name === pair(scope.recipientId)
      );
    },
  };
}
