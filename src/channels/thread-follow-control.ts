import { mutationFailure } from "../mattermost/mutation-error.ts";
import type { openAccountRestConnection } from "../mattermost/native-rest.ts";
import type { openThreadReplyWindow } from "./thread-reply-window.ts";
import { workspaceFailure } from "./workspace-data.ts";

type Account = Pick<
  Awaited<ReturnType<typeof openAccountRestConnection>>,
  "setThreadFollowing" | "readThreadPage"
>;
type Reader = Pick<
  ReturnType<typeof openThreadReplyWindow>,
  "getSnapshot" | "subscribe" | "unavailable" | "rememberFollowing"
>;
type State = {
  value?: boolean;
  wanted?: boolean;
  phase: "pending" | "ready" | "saving" | "checking" | "refused" | "unknown";
};

/** One control belongs to one open, collapsed thread and its authenticated account. */
export function openThreadFollowControl(
  account: Account,
  teamId: string,
  channelId: string,
  rootId: string,
  reader: Reader,
  confirmed: (id: string, following: boolean) => void,
) {
  let state: State = { phase: "pending" };
  let observingPage = true;
  let running = false;
  let readAfter = false;
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const listeners = new Set<() => void>();
  function publish(next: State) {
    state = next;
    for (const listener of listeners) listener();
  }
  function observe() {
    const page = reader.getSnapshot();
    if (page.unavailable) {
      lifetime.abort();
      publish({ phase: "pending" });
      return;
    }
    if (!observingPage) return;
    if (typeof page.isFollowing === "boolean") {
      if (state.phase !== "ready" || state.value !== page.isFollowing)
        publish({ value: page.isFollowing, phase: "ready" });
    } else if (state.phase === "pending" && page.followingChecked) {
      publish({ phase: "unknown" });
    }
  }
  const unsubscribe = reader.subscribe(observe);
  observe();

  async function request(wanted?: boolean) {
    if (wanted !== undefined) {
      await account.setThreadFollowing(
        teamId,
        { id: rootId, rootId: null },
        wanted,
        signal,
      );
      return wanted;
    }
    const page = await account.readThreadPage(
      {
        channelId,
        rootId,
        collapsedThreads: true,
        direction: "down",
        perPage: 1,
      },
      signal,
    );
    if (signal.aborted) return;
    if (page.kind === "inaccessible") {
      reader.unavailable("limited", page.firstInaccessiblePostTime);
      return;
    }
    if (typeof page.root.isFollowing !== "boolean")
      throw new TypeError("Missing collapsed thread subscription.");
    return page.root.isFollowing;
  }

  async function execute(wanted?: boolean): Promise<void> {
    if (signal.aborted || running) return;
    observingPage = false;
    running = true;
    // A parked window cannot retain the previous value across an uncertain action.
    reader.rememberFollowing(undefined);
    const attempted = wanted ?? state.wanted;
    publish({
      value: state.value,
      phase: wanted === undefined ? "checking" : "saving",
      ...(attempted !== undefined && { wanted: attempted }),
    });
    try {
      let following: boolean | undefined;
      try {
        following = await request(wanted);
      } catch (error) {
        if (signal.aborted) return;
        // Read a write refusal before workspaceFailure releases the response body.
        const failure =
          wanted === undefined
            ? null
            : await mutationFailure(error).catch(() => null);
        if (signal.aborted) return;
        let issue = workspaceFailure(error, "network");
        if (wanted !== undefined && issue === "forbidden") {
          try {
            // A write refusal can leave the thread readable. Verify the existing root.
            const actual = await request();
            if (signal.aborted || actual === undefined) return;
            reader.rememberFollowing(actual);
            if (failure?.kind === "refused") {
              if (actual !== state.value) confirmed(rootId, actual);
              publish({ value: actual, phase: "refused", wanted });
            } else {
              publish({ value: actual, phase: "ready" });
              confirmed(rootId, actual);
            }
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
          reader.unavailable(issue);
        else if (failure?.kind === "refused") {
          reader.rememberFollowing(state.value);
          publish({ value: state.value, phase: "refused", wanted });
        } else
          publish({
            phase: "unknown",
            ...(attempted !== undefined && { wanted: attempted }),
          });
        return;
      }
      if (signal.aborted || following === undefined) return;
      reader.rememberFollowing(following);
      publish({ value: following, phase: "ready" });
      confirmed(rootId, following);
    } finally {
      running = false;
      if (readAfter && !signal.aborted) {
        readAfter = false;
        await execute();
      }
    }
  }

  function refresh() {
    if (signal.aborted) return;
    if (running) readAfter = true;
    else void execute();
  }

  function applyMembership(value: boolean) {
    observingPage = false;
    reader.rememberFollowing(value);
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
      applyMembership(value);
    },
    recheckAfterUnfollow(id: string, confirmedFrom?: State) {
      if (id !== rootId || signal.aborted) return false;
      if (!running && confirmedFrom === state) {
        applyMembership(false);
        return false;
      }
      // An uncertain write or an intervening observation needs a signed read.
      refresh();
      return true;
    },
    confirmUnread(atSend?: State) {
      if (signal.aborted) return;
      // The unread receipt implies following at the time of the server write.
      // Another device may already have changed it before the receipt arrived.
      if (running || atSend !== state) refresh();
      else applyMembership(true);
    },
    getSnapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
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
    check: () => (state.phase === "pending" ? Promise.resolve() : execute()),
    acceptedReply: refresh,
    close() {
      lifetime.abort();
      unsubscribe();
      listeners.clear();
    },
  };
}
