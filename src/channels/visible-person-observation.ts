import type { ChannelProfile } from "../mattermost/channel-profiles.ts";
import { isMattermostId } from "../mattermost/model-fields.ts";
import type { MentionConfirmation } from "./mention-profile-check.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { authorsFor } from "./warm-author-profiles.ts";
import { type WorkspaceRead, workspaceFailure } from "./workspace-data.ts";

type Account = Pick<
  WorkspaceConnection,
  "lifetime" | "readSavedProfiles" | "refreshVisiblePerson"
>;
type Snapshot =
  | WorkspaceRead<ChannelProfile>
  | { status: "closed"; value: null };

/** One opened profile. The source signal ends when its presentation changes or loses access. */
export function observeVisiblePerson(
  account: Account,
  id: string,
  source: AbortSignal,
  online: boolean,
  confirmation?: MentionConfirmation,
) {
  if (!isMattermostId(id)) throw TypeError("Invalid Mattermost profile ID.");
  const authors = authorsFor(account);
  const select = authors.select([id]);
  const denialAtOpen = authors.deniedThrough(id);
  const lifetime = new AbortController();
  const signal = AbortSignal.any([source, account.lifetime, lifetime.signal]);
  const listeners = new Set<() => void>();
  let status: Snapshot["status"] = "loading";
  let state: Snapshot = { status, value: null };
  let running = false;
  let readyGap: number | undefined;
  let cachedThrough = confirmation?.cachedThrough;
  const mayShowCached = () =>
    !confirmation ||
    (online &&
      cachedThrough === authors.mentionGap() &&
      confirmation.stillCurrent?.() !== false);

  function publish(next = status) {
    status = next;
    const known = select().get(id);
    const visible =
      next !== "closed" && next !== "unauthorized" && next !== "session";
    // After missed directory events the cached label is still useful, but
    // the profile and its actions must wait for the exact ID read.
    const mismatch =
      confirmation &&
      next === "ready" &&
      (known?.username !== confirmation.username ||
        confirmation.stillCurrent?.() === false);
    const settled =
      visible && (known === null || mismatch) ? "forbidden" : next;
    const value =
      visible &&
      settled !== "forbidden" &&
      (mayShowCached() || next === "ready")
        ? (known ?? null)
        : null;
    if (state.status !== settled || state.value !== value) {
      state =
        settled === "closed"
          ? { status: settled, value: null }
          : { status: settled, value };
      for (const listener of listeners) listener();
    }
  }

  async function retry(connected: boolean) {
    if (signal.aborted || running) return;
    running = true;
    const read = authors.begin([id]);
    signal.addEventListener("abort", read.stop, { once: true });
    let stage: "storage" | "network" = "storage";
    try {
      if (mayShowCached() && !authors.knows(id)) {
        publish("loading");
        const cached = await account.readSavedProfiles({
          ids: [id],
          usernames: [],
        });
        signal.throwIfAborted();
        const known = cached.profiles[id];
        if (known && known.id !== id)
          throw TypeError("Unexpected saved profile identity.");
        read.publish([id], () => known, "saved");
      }
      publish(connected ? "refreshing" : "offline");
      if (!connected || signal.aborted) return;
      stage = "network";
      // Both checks must belong to the same uninterrupted event window.
      // A gap or expiration during the ID read requires fresh evidence.
      while (!signal.aborted) {
        const gap = authors.mentionGap();
        let exact: ChannelProfile | null;
        try {
          if (confirmation?.checkLonger) {
            const eligible = await confirmation.checkLonger(signal);
            signal.throwIfAborted();
            if (gap !== authors.mentionGap()) continue;
            if (!eligible) {
              publish("forbidden");
              return;
            }
          }
          exact = await account.refreshVisiblePerson(id, signal);
        } catch (error) {
          signal.throwIfAborted();
          if (
            confirmation &&
            gap !== authors.mentionGap() &&
            workspaceFailure(error, "network") === "network"
          )
            continue;
          throw error;
        }
        signal.throwIfAborted();
        if (exact && exact.id !== id)
          throw TypeError("Unexpected Mattermost profile identity.");
        if (confirmation && gap !== authors.mentionGap()) continue;
        if (
          exact &&
          exact.username === confirmation?.username &&
          confirmation.expired?.()
        ) {
          cachedThrough = undefined;
          publish("refreshing");
          continue;
        }
        read.publish([id], () => exact ?? undefined, "exact");
        if (confirmation && exact?.username !== confirmation.username) {
          if (exact) authors.retireMention(confirmation.username, id);
          publish("forbidden");
        } else {
          readyGap = gap;
          publish("ready");
        }
        return;
      }
    } catch (error) {
      if (signal.aborted) return;
      const failure = workspaceFailure(error, stage);
      if (failure === "forbidden")
        read.publish([id], () => undefined, "server");
      if (failure === "session" || failure === "unauthorized") authors.close();
      if (!signal.aborted) publish(failure);
    } finally {
      signal.removeEventListener("abort", read.stop);
      read.stop();
      running = false;
    }
  }

  if (signal.aborted || authors.isClosed()) {
    lifetime.abort();
    publish("closed");
  } else {
    const owner = {};
    authors.pin(owner, [id]);
    const unsubscribe = authors.subscribe(() => {
      if (authors.isClosed()) lifetime.abort();
      else if (!signal.aborted) {
        if (
          confirmation &&
          state.status === "ready" &&
          readyGap !== authors.mentionGap()
        ) {
          void retry(true);
        } else publish();
      }
    });
    signal.addEventListener(
      "abort",
      () => {
        unsubscribe();
        authors.pin(owner, []);
        publish("closed");
        listeners.clear();
      },
      { once: true },
    );
    void retry(online);
  }
  return {
    getSnapshot: () => state,
    lostAccess: () => authors.deniedThrough(id) > denialAtOpen,
    subscribe(listener: () => void) {
      if (!signal.aborted) listeners.add(listener);
      return () => listeners.delete(listener);
    },
    retry,
    close: () => lifetime.abort(),
  };
}
