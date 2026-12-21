import type { namedChannelNavigation } from "../channels/named-channel-navigation.ts";
import { workspaceFailure } from "../channels/workspace-data.ts";
import type { OwnPendingRequest } from "../mattermost/account-channel-join-request.ts";
import type {
  AccessAction,
  AccessPrompt,
  AccessStatus,
  RequestStep,
} from "./PrivateChannelAccess.tsx";

type Route = ReturnType<typeof namedChannelNavigation>;
type Destination = Awaited<ReturnType<Route["inspectDestination"]>>;

export async function openPrivateChannelAccess(
  source: Route,
  initial: RequestStep,
  previousMembership: string,
  signal: AbortSignal,
  show: (prompt: AccessPrompt) => void,
  close: () => void,
  resumePost?: () => void,
) {
  let step = initial;
  let draft = "";
  let pending: OwnPendingRequest | null = null;
  let status: AccessStatus = "reading";
  let reason: string | undefined;

  let readingPost = false;
  function onPost() {
    if (!resumePost) return;
    readingPost = true;
    resumePost();
  }

  function canDismiss() {
    return status !== "sending" && status !== "withdrawing";
  }
  function dismiss() {
    if (canDismiss()) close();
  }

  function display(
    next: AccessStatus,
    answer?: (action: AccessAction) => void,
  ) {
    signal.throwIfAborted();
    status = next;
    show({
      kind: "access",
      step,
      pending,
      draft,
      previousMembership,
      status,
      reason,
      answer,
      dismissible: canDismiss(),
      close: dismiss,
      edit: (value) => {
        if (signal.aborted) return;
        draft = value;
        display(status, answer);
      },
    });
  }

  function readFailure(cause: unknown) {
    signal.throwIfAborted();
    if (readingPost || workspaceFailure(cause, "network") !== "network")
      throw cause;
  }

  function choose() {
    return new Promise<AccessAction | undefined>((resolve) => {
      let settled = false;
      const abort = () => resolve(undefined);
      signal.addEventListener("abort", abort, { once: true });
      display(status, (action) => {
        if (settled || signal.aborted) return;
        settled = true;
        signal.removeEventListener("abort", abort);
        resolve(action);
      });
    });
  }

  function finish(target: Destination) {
    return target.kind === "channelReady" ||
      target.kind === "ready" ||
      target.kind === "unavailable"
      ? target
      : ({ kind: "destinationChanged" } as const);
  }

  async function checkMembership() {
    display("approving");
    try {
      const membership = await source.inspectDestination(signal, onPost);
      signal.throwIfAborted();
      if (membership.kind !== "requestAccess") return finish(membership);
      step = membership;
    } catch (cause) {
      readFailure(cause);
    }
  }

  display("reading");
  try {
    pending = (await source.readRequest(step, signal)).pending;
    status = pending ? "pending" : "empty";
  } catch (cause) {
    readFailure(cause);
    status = "readFailed";
  }

  for (;;) {
    const action = await choose();
    signal.throwIfAborted();
    if (!action) return { kind: "cancelled" } as const;
    const previous: AccessStatus = status;
    if (action.kind === "check" && previous === "approvalUnconfirmed") {
      const result = await checkMembership();
      if (result) return result;
      status = "approvalUnconfirmed";
      continue;
    }
    display(
      action.kind === "check"
        ? "reading"
        : action.kind === "submit"
          ? "sending"
          : "withdrawing",
    );
    try {
      const next =
        action.kind === "check"
          ? await source.inspect(signal, onPost)
          : await source.changeRequest(action, signal, onPost);
      signal.throwIfAborted();
      reason = undefined;
      if (next.kind === "requestAccess") {
        const confirmedWithdrawal = "withdrawn" in next && next.withdrawn;
        step = next;
        pending = next.pending;
        if (confirmedWithdrawal) draft = "";
        status = pending
          ? "pending"
          : confirmedWithdrawal
            ? "withdrawn"
            : action.kind === "check" && previous === "readFailed"
              ? "empty"
              : "checkedEmpty";
        continue;
      }
      if (next.kind === "requestApproved") {
        const result = await checkMembership();
        if (result) return result;
        status = "approvalUnconfirmed";
        continue;
      }
      if (next.kind === "requestFailed") {
        if (next.result.kind === "unauthorized") return "unauthorized";
        if (next.result.kind === "refused") {
          reason = next.result.refusal.message ?? undefined;
          status =
            action.kind === "submit" ? "submitRefused" : "withdrawRefused";
        } else
          status =
            action.kind === "submit"
              ? "submitUnconfirmed"
              : "withdrawUnconfirmed";
        continue;
      }
      return finish(next);
    } catch (cause) {
      readFailure(cause);
      status =
        action.kind === "check"
          ? previous
          : action.kind === "submit"
            ? "submitUnconfirmed"
            : "withdrawUnconfirmed";
    }
  }
}
