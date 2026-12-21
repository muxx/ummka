import type { openAccountRestConnection } from "../mattermost/native-rest.ts";
import type { inspectConversationTarget } from "./inspect-conversation-target.ts";
import { inspectPostTarget } from "./inspect-post-target.ts";

type Named = Awaited<ReturnType<typeof inspectConversationTarget>>;
export type ConversationLinkScope = {
  teamId?: string;
  channel?: { id: string; type: "O" | "P" | "G" | "D" };
  personalKind?: "G" | "D";
  recipientId?: string;
};

// The server may expose the channel only after the user joins its team.
export function namedChannelNavigation(
  account: Parameters<typeof inspectPostTarget>[0] &
    Pick<
      Awaited<ReturnType<typeof openAccountRestConnection>>,
      | "readOwnChannelJoinRequest"
      | "submitOwnChannelJoinRequest"
      | "withdrawOwnChannelJoinRequest"
    >,
  postId: string | null,
  refresh: (signal: AbortSignal) => Promise<Named>,
  scope: ConversationLinkScope = {},
) {
  async function inspectDestination(signal: AbortSignal, onPost?: () => void) {
    signal.throwIfAborted();
    const current = await refresh(signal);
    signal.throwIfAborted();
    if (current.kind === "conversation-address")
      return { kind: "unsupported" } as const;
    if (current.kind !== "channel" && current.kind !== "join-team")
      return { kind: "unavailable" } as const;
    if (
      scope.personalKind !== undefined ||
      (scope.teamId !== undefined && current.team.id !== scope.teamId)
    )
      return { kind: "destinationChanged" } as const;
    scope.teamId = current.team.id;
    if (current.kind === "join-team")
      return scope.channel === undefined && postId === null
        ? ({ kind: "joinTeam", team: current.team, channel: null } as const)
        : ({ kind: "destinationChanged" } as const);
    const { team, channel } = current;
    if (
      scope.channel &&
      (channel.id !== scope.channel.id || channel.type !== scope.channel.type)
    )
      return { kind: "destinationChanged" } as const;
    const channelId = channel.id;
    scope.channel = { id: channel.id, type: channel.type };
    const joined = channel.membership === "member";
    if (!joined && channel.archived) return { kind: "unavailable" } as const;
    const needsRequest =
      !joined && channel.type === "P" && channel.privateAdmission === "request";
    if (
      !joined &&
      channel.type === "P" &&
      !needsRequest &&
      channel.privateAdmission !== "confirm"
    )
      return { kind: "unavailable" } as const;
    if (postId !== null) {
      if (joined) onPost?.();
      const target = await inspectPostTarget(
        account,
        {
          kind: "post",
          id: postId,
          namedChannel: {
            teamId: team.id,
            channelId,
            kind: channel.type,
            joined,
          },
        },
        team.id,
        signal,
      );
      if (!needsRequest || target.kind !== "confirmPrivateChannel")
        return target;
    }
    if (needsRequest)
      return {
        kind: "requestAccess",
        teamId: team.id,
        channelId,
        teamName: team.displayName,
        displayName: channel.displayName,
        purpose: channel.purpose,
      } as const;
    if (joined)
      return {
        kind: "channelReady",
        teamId: team.id,
        channelId: channel.id,
      } as const;
    const destination = {
      team,
      channel: {
        id: channel.id,
        kind: channel.type,
        displayName: channel.displayName,
      },
    };
    return channel.type === "P"
      ? ({ kind: "confirmPrivateChannel", ...destination } as const)
      : ({ kind: "joinChannel", ...destination } as const);
  }
  async function readRequest(
    state: Extract<
      Awaited<ReturnType<typeof inspectDestination>>,
      { kind: "requestAccess" }
    >,
    signal: AbortSignal,
  ) {
    const pending = await account.readOwnChannelJoinRequest(
      state.channelId,
      signal,
    );
    signal.throwIfAborted();
    return { ...state, pending };
  }
  async function inspect(signal: AbortSignal, onPost?: () => void) {
    const state = await inspectDestination(signal, onPost);
    return state.kind === "requestAccess" ? readRequest(state, signal) : state;
  }
  async function changeRequest(
    action:
      | { kind: "submit"; message: string }
      | { kind: "withdraw"; requestId: string },
    signal: AbortSignal,
    onPost?: () => void,
  ) {
    // Re-resolve the same link before a write, including the post and the current request.
    const state = await inspect(signal, onPost);
    signal.throwIfAborted();
    if (state.kind === "ready" || state.kind === "channelReady") return state;
    if (state.kind !== "requestAccess")
      return { kind: "destinationChanged" } as const;
    if (action.kind === "submit") {
      if (state.pending) return state;
      const submitted = await account.submitOwnChannelJoinRequest(
        state.channelId,
        action.message,
        signal,
      );
      signal.throwIfAborted();
      if (submitted.kind === "pending")
        return { ...state, pending: submitted.request };
      if (submitted.kind === "approved")
        return { kind: "requestApproved" } as const;
      return { kind: "requestFailed", result: submitted } as const;
    }
    if (!state.pending || state.pending.id !== action.requestId) return state;
    const withdrawn = await account.withdrawOwnChannelJoinRequest(
      state.channelId,
      signal,
    );
    signal.throwIfAborted();
    if (withdrawn.kind !== "withdrawn")
      return { kind: "requestFailed", result: withdrawn } as const;
    if (withdrawn.request.id !== action.requestId)
      return {
        kind: "requestFailed",
        result: { kind: "unconfirmed" },
      } as const;
    return { ...state, pending: null, withdrawn: true };
  }
  return {
    kind: "channel" as const,
    postId,
    inspect,
    inspectDestination,
    readRequest,
    changeRequest,
  };
}
