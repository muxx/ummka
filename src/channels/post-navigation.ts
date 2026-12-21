import type { LocalPending } from "../mattermost/account-membership.ts";
import { PostObservationSuperseded } from "../mattermost/message-anchors.ts";
import type { openAccountRestConnection } from "../mattermost/native-rest.ts";
import type { MembershipTarget } from "../mattermost/own-membership.ts";
import type { directConversationNavigation } from "./direct-conversation-navigation.ts";
import type { groupConversationNavigation } from "./group-conversation-navigation.ts";
import { inspectPostTarget } from "./inspect-post-target.ts";
import type { namedChannelNavigation } from "./named-channel-navigation.ts";
import { workspaceFailure } from "./workspace-data.ts";

type Account = Pick<
  Awaited<ReturnType<typeof openAccountRestConnection>>,
  | "readFileAnchor"
  | "readPostAnchor"
  | "readPostDestination"
  | "changeOwnMembership"
>;
type ConversationRoute =
  | ReturnType<typeof namedChannelNavigation>
  | ReturnType<typeof groupConversationNavigation>
  | ReturnType<typeof directConversationNavigation>;
export type MembershipReceipt = MembershipTarget & { name?: string };
type Source = Parameters<typeof inspectPostTarget>[1] | ConversationRoute;
type Step = Awaited<
  | ReturnType<typeof inspectPostTarget>
  | ReturnType<ConversationRoute["inspectDestination"]>
>;
type Consent = Extract<Step, { kind: "joinTeam" | "confirmPrivateChannel" }>;

export function openPostNavigation(
  account: Account,
  source: Source,
  selectedTeamId: string | null,
  confirm: (request: Consent) => Promise<boolean>,
  routeSignal?: AbortSignal,
  onJoined?: (membership: MembershipReceipt) => void,
  onMembershipWrite?: (operation: "join" | "save" | null) => void,
) {
  const origin = { ...source };
  const lifetime = new AbortController();
  const signal = routeSignal
    ? AbortSignal.any([routeSignal, lifetime.signal])
    : lifetime.signal;
  const joined: MembershipTarget[] = [];
  let pendingLocal:
    | { result: LocalPending; target: MembershipTarget }
    | undefined;
  let scope: { teamId: string; channelId?: string } | undefined;
  let consent: { team: boolean; privateChannel: boolean } | undefined;
  // One consent can cover multiple joins. Rechecking the destination is
  // cancellable between them, but applying a local receipt is itself a write.
  async function write<T>(operation: "join" | "save", apply: () => Promise<T>) {
    onMembershipWrite?.(operation);
    try {
      return await apply();
    } finally {
      if (!signal.aborted) onMembershipWrite?.(null);
    }
  }
  async function navigate() {
    signal.throwIfAborted();
    if (pendingLocal) {
      const { result, target } = pendingLocal;
      const sync = await write("save", () => result.retryLocal());
      signal.throwIfAborted();
      if (sync.kind === "localPending")
        return {
          target: {
            kind: "membershipLocalPending",
            membership: target,
          } as const,
          joined,
        };
      pendingLocal = undefined;
    }
    for (;;) {
      let step: Step;
      try {
        step =
          "inspectDestination" in origin
            ? await origin.inspectDestination(signal)
            : await inspectPostTarget(account, origin, selectedTeamId, signal);
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof PostObservationSuperseded)
          return { target: { kind: "cancelled" } as const, joined };
        if (joined.length === 0) throw error;
        const reason = workspaceFailure(error, "network");
        if (reason === "session" || reason === "unauthorized") throw error;
        return { target: { kind: "readFailed", reason } as const, joined };
      }
      signal.throwIfAborted();
      if (
        step.kind !== "joinTeam" &&
        step.kind !== "confirmPrivateChannel" &&
        step.kind !== "joinChannel"
      ) {
        if (
          (step.kind === "ready" || step.kind === "channelReady") &&
          scope &&
          (step.teamId !== scope.teamId ||
            (scope.channelId !== undefined &&
              step.channelId !== scope.channelId))
        )
          return { target: { kind: "destinationChanged" } as const, joined };
        return { target: step, joined };
      }
      if (
        scope &&
        (step.team.id !== scope.teamId ||
          (scope.channelId !== undefined &&
            step.channel?.id !== scope.channelId))
      )
        return { target: { kind: "destinationChanged" } as const, joined };
      scope = { teamId: step.team.id, channelId: step.channel?.id };
      if (
        step.kind !== "joinChannel" &&
        (!consent ||
          (step.kind === "joinTeam" && !consent.team) ||
          (step.channel?.kind === "P" && !consent.privateChannel))
      ) {
        const requested = {
          team: step.kind === "joinTeam",
          privateChannel: step.channel?.kind === "P",
        };
        const accepted = await confirm(step);
        signal.throwIfAborted();
        if (!accepted)
          return { target: { kind: "cancelled" } as const, joined };
        consent = requested;
        continue;
      }
      const target =
        step.kind === "joinTeam"
          ? { kind: "team" as const, id: step.team.id }
          : { kind: "channel" as const, id: step.channel.id };
      if (
        joined.some(
          (item) => item.kind === target.kind && item.id === target.id,
        )
      )
        return {
          target: {
            kind: "membershipUnconfirmed",
            membership: target,
          } as const,
          joined,
        };
      const membership =
        target.kind === "channel"
          ? { ...target, teamId: step.team.id }
          : target;
      const result = await write("join", () =>
        account.changeOwnMembership(membership, "join", signal),
      );
      signal.throwIfAborted();
      if (
        result.kind !== "applied" &&
        result.kind !== "superseded" &&
        result.kind !== "localPending"
      )
        return {
          target: {
            kind: "membershipFailed",
            membership: target,
            result,
          } as const,
          joined,
        };
      joined.push(target);
      onJoined?.(
        "inspectDestination" in origin
          ? {
              ...target,
              name:
                step.kind === "joinTeam"
                  ? step.team.displayName
                  : step.channel.displayName,
            }
          : target,
      );
      if (result.kind === "localPending") {
        pendingLocal = { result, target };
        return {
          target: {
            kind: "membershipLocalPending",
            membership: target,
          } as const,
          joined,
        };
      }
    }
  }

  let pending: ReturnType<typeof navigate> | undefined;
  let retrying: ReturnType<typeof navigate> | undefined;
  return {
    close() {
      lifetime.abort();
      pendingLocal = undefined;
    },
    retryLocal() {
      if (retrying) return retrying;
      if (!pendingLocal) throw new Error("No pending local membership change.");
      retrying = navigate().finally(() => {
        retrying = undefined;
      });
      pending = retrying;
      return retrying;
    },
    open() {
      pending ??= navigate();
      return pending;
    },
  };
}
