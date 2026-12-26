import { ResponseError } from "../../vendor/mattermost/index.js";
import { withAbortSignals } from "../device/abort-signal.ts";
import { releaseErrorBody } from "../mattermost/account-directory-error.ts";
import { mutationFailure } from "../mattermost/mutation-error.ts";
import type { openAccountRestConnection } from "../mattermost/native-rest.ts";
import type { openThreadReplyWindow } from "./thread-reply-window.ts";
import { workspaceFailure } from "./workspace-data.ts";

type Connection = Awaited<ReturnType<typeof openAccountRestConnection>>;
type Account = Pick<Connection, "setThreadFollowing" | "readThreadPage"> &
  Partial<Pick<Connection, "lifetime">>;
type Reader = Pick<
  ReturnType<typeof openThreadReplyWindow>,
  "getSnapshot" | "subscribe" | "unavailable" | "rememberFollowing"
>;
type State = {
  unknownFromRefresh?: true;
  value?: boolean;
  wanted?: boolean;
  refused?: true;
  phase: "pending" | "ready" | "saving" | "checking" | "refused" | "unknown";
};

type SubscriptionOperation = {
  state?: State;
  observe?: (following?: boolean) => void;
  menuWanted?: boolean;
  listeners: Set<() => void>;
  recipients: Set<(following: boolean) => void>;
};
const accountOperations = new WeakMap<
  object,
  Map<string, SubscriptionOperation>
>();

type Confirmation = (
  id: string,
  following: boolean,
  menuWanted: boolean | undefined,
) => void;
const accountConfirmations = new WeakMap<object, Set<Confirmation>>();

export function subscribeThreadFollowing(
  account: Account,
  confirmed: Confirmation,
) {
  const key = account.lifetime ?? account;
  const listeners = accountConfirmations.get(key) ?? new Set<Confirmation>();
  accountConfirmations.set(key, listeners);
  listeners.add(confirmed);
  return () => {
    listeners.delete(confirmed);
  };
}

export function observeThreadFollowWrite(
  account: Pick<Account, "lifetime">,
  rootId: string,
  following: boolean,
) {
  const observe = accountOperations
    .get(account.lifetime ?? account)
    ?.get(rootId)?.observe;
  observe?.(following);
  return Boolean(observe);
}

/** A followed list row already supplies the initial membership. */
export function openThreadFollowControl(
  account: Account,
  teamId: string,
  channelId: string,
  rootId: string,
  source: Reader | Pick<Reader, "unavailable">,
  confirmed?: (id: string, following: boolean) => void,
) {
  const key = account.lifetime ?? account;
  const operations =
    accountOperations.get(key) ?? new Map<string, SubscriptionOperation>();
  accountOperations.set(key, operations);
  const operation: SubscriptionOperation = operations.get(rootId) ?? {
    listeners: new Set(),
    recipients: new Set(),
  };
  operations.set(rootId, operation);
  const reader = "getSnapshot" in source ? source : undefined;
  let state: State = reader
    ? { phase: "pending" }
    : { phase: "ready", value: true };
  let observingPage = true;
  let running = false;
  let readAfter = false;
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const listeners = new Set<() => void>();
  function notify() {
    for (const listener of operation.listeners) listener();
  }
  function publish(next: State) {
    state = next;
    if (running && (next.phase === "checking" || next.phase === "saving"))
      operation.state = next;
    notify();
  }
  function shareMembership(following: boolean) {
    for (const receive of operation.recipients)
      if (receive !== applyMembership) receive(following);
  }
  function confirm(following: boolean, reportAction = true) {
    shareMembership(following);
    confirmed?.(rootId, following);
    const menuWanted = reportAction ? operation.menuWanted : undefined;
    operation.menuWanted = undefined;
    for (const listener of accountConfirmations.get(key) ?? [])
      listener(rootId, following, menuWanted);
  }
  function observe() {
    const page = reader?.getSnapshot();
    if (!page) return;
    if (page.unavailable) {
      lifetime.abort();
      publish({ phase: "pending" });
      return;
    }
    if (!observingPage) return;
    if (typeof page.isFollowing === "boolean") {
      if (state.phase !== "ready" || state.value !== page.isFollowing)
        publish({ value: page.isFollowing, phase: "ready" });
    } else if (state.phase === "pending" && page.followingCheck) {
      publish({
        phase: "unknown",
        ...(page.followingCheck === "refresh-failed" && {
          unknownFromRefresh: true,
        }),
      });
    }
  }
  const unsubscribe = reader?.subscribe(observe);
  observe();

  function readMembership(active: AbortSignal) {
    return account.readThreadPage(
      {
        channelId,
        rootId,
        collapsedThreads: true,
        direction: "down",
        perPage: 1,
        purpose: "subscription",
      },
      active,
    );
  }

  function complete(following: boolean, reportAction = true) {
    applyMembership(following);
    confirm(following, reportAction);
  }

  async function execute(wanted?: boolean): Promise<void> {
    if (
      signal.aborted ||
      operation.observe ||
      (wanted !== undefined && operation.state?.phase === "unknown")
    )
      return;
    observingPage = false;
    running = true;
    let observedWrite = false;
    let conflictingEvent = false;
    let refused = wanted === undefined && (operation.state ?? state).refused;
    let checking: AbortController | undefined;
    operation.observe = (following) => {
      if (operation.state?.phase === "saving") {
        observedWrite = true;
        if (following !== wanted) conflictingEvent = true;
      } else checking?.abort();
    };
    async function verify(accept: (following: boolean) => void) {
      while (!signal.aborted) {
        const attempt = new AbortController();
        checking = attempt;
        let page: Awaited<ReturnType<typeof readMembership>>;
        try {
          page = await withAbortSignals(
            [signal, attempt.signal],
            readMembership,
          );
        } catch (error) {
          if (signal.aborted || attempt.signal.aborted) {
            if (error instanceof ResponseError) void releaseErrorBody(error);
            continue;
          }
          throw error;
        } finally {
          checking = undefined;
        }
        if (signal.aborted || attempt.signal.aborted) continue;
        if (page.kind === "inaccessible") {
          source.unavailable("limited", page.firstInaccessiblePostTime);
          return;
        }
        if (typeof page.root.isFollowing !== "boolean")
          throw new TypeError("Missing collapsed thread subscription.");
        accept(page.root.isFollowing);
        return;
      }
    }
    // A parked window cannot retain the previous value across an uncertain action.
    reader?.rememberFollowing(undefined);
    const attempted = wanted ?? operation.state?.wanted ?? state.wanted;
    if (wanted !== undefined || (!reader && attempted !== undefined))
      operation.menuWanted = reader ? undefined : attempted;
    publish({
      value: state.value,
      phase: wanted === undefined ? "checking" : "saving",
      ...(attempted !== undefined && { wanted: attempted }),
    });
    try {
      let requested = wanted;
      try {
        if (wanted !== undefined)
          await account.setThreadFollowing(
            teamId,
            { id: rootId, rootId: null },
            wanted,
            signal,
          );
        if (signal.aborted) return;
        if (wanted === undefined || conflictingEvent) {
          requested = undefined;
          if (conflictingEvent)
            publish({ value: state.value, phase: "checking", wanted });
          await verify((actual) => complete(actual, !refused));
        } else complete(wanted);
      } catch (error) {
        if (signal.aborted) return;
        // Read a write refusal before workspaceFailure releases the response body.
        const failure =
          requested === undefined
            ? null
            : await mutationFailure(error).catch(() => null);
        if (failure?.kind === "refused") refused = true;
        if (signal.aborted) return;
        let issue = workspaceFailure(error, "network");
        const verifyRefusal =
          failure?.kind === "refused" && (observedWrite || readAfter);
        if (
          requested !== undefined &&
          (issue === "forbidden" || verifyRefusal)
        ) {
          try {
            // A refusal settles this write, but a membership event can reflect another client.
            readAfter = false;
            publish({ value: state.value, phase: "checking", wanted });
            await verify((actual) => {
              if (failure?.kind === "refused") {
                reader?.rememberFollowing(actual);
                if (actual !== state.value) confirm(actual, false);
                else shareMembership(actual);
                publish({ value: actual, phase: "refused", wanted });
              } else complete(actual);
            });
            return;
          } catch (cause) {
            if (signal.aborted) return;
            issue = workspaceFailure(cause, "network");
          }
        }
        if (
          issue === "forbidden" ||
          issue === "session" ||
          issue === "unauthorized"
        )
          source.unavailable(issue);
        else if (failure?.kind === "refused" && !verifyRefusal) {
          reader?.rememberFollowing(state.value);
          publish({ value: state.value, phase: "refused", wanted });
        } else {
          publish({
            phase: "unknown",
            ...(attempted !== undefined && { wanted: attempted }),
            ...(refused && { refused }),
          });
          if (!refused && requested !== undefined && observedWrite)
            readAfter = true;
        }
        return;
      }
    } finally {
      running = false;
      operation.observe = undefined;
      operation.state =
        attempted !== undefined && (signal.aborted || state.phase === "unknown")
          ? {
              phase: "unknown",
              wanted: attempted,
              ...(refused && { refused }),
            }
          : undefined;
      if (!operation.state) operation.menuWanted = undefined;
      notify();
      if (readAfter && !signal.aborted) {
        readAfter = false;
        await execute();
      }
    }
  }

  function refresh() {
    if (signal.aborted) return;
    if (running && operation.state?.phase === "saving") readAfter = true;
    else if (operation.observe) operation.observe();
    else void execute();
  }

  function applyMembership(value: boolean) {
    observingPage = false;
    reader?.rememberFollowing(value);
    publish({ value, phase: "ready" });
  }

  return {
    reconcile() {
      // Until an explicit confirmation, history reconciliation supplies the subscription.
      if (!observingPage) refresh();
    },
    confirmMembership(id: string, value: boolean) {
      if (id !== rootId || signal.aborted) return;
      if (running) {
        readAfter = true;
        return;
      }
      if (operation.state?.phase === "unknown") {
        const { refused } = operation.state;
        operation.state = undefined;
        complete(value, !refused);
      } else applyMembership(value);
    },
    confirmUnread(atSend?: State) {
      if (signal.aborted) return;
      // The unread receipt implies following at the time of the server write.
      // Another device may already have changed it before the receipt arrived.
      if (observeThreadFollowWrite(account, rootId, true)) return;
      if (atSend !== state) refresh();
      else applyMembership(true);
    },
    getSnapshot: () => operation.state ?? state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      operation.listeners.add(listener);
      operation.recipients.add(applyMembership);
      return () => {
        listeners.delete(listener);
        operation.listeners.delete(listener);
        if (!listeners.size) operation.recipients.delete(applyMembership);
      };
    },
    toggle() {
      if (
        running ||
        (state.phase !== "ready" && state.phase !== "refused") ||
        state.value === undefined
      )
        return Promise.resolve();
      return execute(!state.value);
    },
    check: () =>
      (operation.state ?? state).phase === "pending"
        ? Promise.resolve()
        : execute(),
    acceptedReply: refresh,
    close() {
      lifetime.abort();
      unsubscribe?.();
      for (const listener of listeners) operation.listeners.delete(listener);
      listeners.clear();
      operation.recipients.delete(applyMembership);
    },
  };
}
