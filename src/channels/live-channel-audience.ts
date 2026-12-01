import type { SectionValue } from "./use-info-read.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { workspaceFailure } from "./workspace-data.ts";

type Account = Pick<WorkspaceConnection, "readChannelMemberCount" | "lifetime">;
type AudienceValue =
  | SectionValue<number>
  | { status: "session" }
  | { status: "unauthorized" };
type Reading = {
  teamId: string | null;
  value: AudienceValue;
  // A visible value can survive background refresh; a typing decision cannot.
  confirmed: number | undefined;
  refreshQueued: boolean;
  request: AbortController | undefined;
  refreshAfterPause: boolean;
  leftBeforeWriter: boolean;
  listeners: Set<() => void>;
};
const loading: SectionValue<number> = { status: "loading" };
const offline: SectionValue<number> = { status: "offline" };

function createChannelAudience(account: Account) {
  const readings = new Map<string, Reading>();
  let socket: string | null = null;
  let readingPaused = false;
  function publish(reading: Reading, value: AudienceValue) {
    reading.value = value;
    for (const notify of reading.listeners) notify();
  }
  function refresh(channelId: string, reading: Reading) {
    if (
      account.lifetime.aborted ||
      reading.request ||
      reading.value.status === "denied"
    )
      return;
    if (readingPaused) {
      reading.refreshAfterPause = true;
      return;
    }
    reading.refreshAfterPause = false;
    const request = new AbortController();
    reading.request = request;
    const signal = AbortSignal.any([request.signal, account.lifetime]);
    function finish() {
      if (signal.aborted) return false;
      reading.request = undefined;
      return true;
    }
    void account.readChannelMemberCount(channelId, signal).then(
      (count) => {
        if (!finish()) return;
        reading.confirmed = socket === null ? undefined : count;
        publish(reading, { status: "ready", value: count });
      },
      (error) => {
        const failure = workspaceFailure(error, "network");
        if (!finish()) return;
        if (failure === "session" || failure === "unauthorized") {
          publish(reading, { status: failure });
          return;
        }
        publish(reading, {
          status: failure === "forbidden" ? "denied" : "failed",
        });
      },
    );
  }
  function retireRequest(reading: Reading) {
    const request = reading.request;
    reading.request = undefined;
    request?.abort();
  }
  function deny(reading: Reading) {
    if (socket === null) reading.leftBeforeWriter = true;
    if (reading.value.status === "denied") return;
    retireRequest(reading);
    reading.confirmed = undefined;
    reading.refreshAfterPause = false;
    publish(reading, { status: "denied" });
  }
  function invalidate(channelId: string) {
    const reading = readings.get(channelId);
    if (!reading) return;
    reading.confirmed = undefined;
    retireRequest(reading);
    if (reading.refreshQueued) return;
    reading.refreshQueued = true;
    queueMicrotask(() => {
      reading.refreshQueued = false;
      if (readings.get(channelId) === reading) refresh(channelId, reading);
    });
  }

  return {
    view(channelId: string | null, online: boolean, teamId: string | null) {
      return {
        snapshot: () =>
          online ? (readings.get(channelId ?? "")?.value ?? loading) : offline,
        subscribe(notify: () => void) {
          if (!channelId || !online) return () => {};
          let reading = readings.get(channelId);
          if (!reading) {
            reading = {
              teamId,
              value: loading,
              confirmed: undefined,
              refreshQueued: false,
              request: undefined,
              refreshAfterPause: false,
              leftBeforeWriter: false,
              listeners: new Set(),
            };
            readings.set(channelId, reading);
            refresh(channelId, reading);
          }
          const entry = reading;
          entry.listeners.add(notify);
          return () => {
            entry.listeners.delete(notify);
            if (entry.listeners.size > 0) return;
            retireRequest(entry);
            readings.delete(channelId);
          };
        },
        retry() {
          if (!channelId || !online) return;
          const reading = readings.get(channelId);
          if (!reading || reading.value.status === "denied") return;
          if (reading.value.status === "failed") publish(reading, loading);
          invalidate(channelId);
        },
      };
    },
    confirmed(channelId: string) {
      if (!account.lifetime.aborted) return readings.get(channelId)?.confirmed;
    },
    membership(channelId: string, own?: "joined" | "left") {
      const reading = readings.get(channelId);
      if (!reading) return;
      if (own === "left") {
        deny(reading);
        return;
      }
      if (own === "joined") {
        reading.leftBeforeWriter = false;
        if (reading.value.status === "denied") publish(reading, loading);
      }
      invalidate(channelId);
    },
    teamDeparture(teamId: string, own: boolean) {
      for (const [id, reading] of readings) {
        if (reading.teamId !== teamId) continue;
        if (own) deny(reading);
        else invalidate(id);
      }
    },
    activeMembersChanged() {
      for (const id of readings.keys()) invalidate(id);
    },
    pauseReading() {
      if (readingPaused) return;
      readingPaused = true;
      for (const reading of readings.values()) {
        reading.confirmed = undefined;
        if (reading.request) {
          reading.refreshAfterPause = true;
          retireRequest(reading);
        }
      }
    },
    freshQueue() {
      // A replacement queue cannot replay the join following an old departure.
      for (const reading of readings.values()) {
        reading.leftBeforeWriter = false;
        if (reading.value.status === "denied") publish(reading, loading);
      }
    },
    socketChanged(next: string | null) {
      if (socket === next) return;
      const resumedReading = readingPaused;
      socket = next;
      readingPaused = false;
      for (const [id, reading] of readings) {
        reading.confirmed = undefined;
        // Socket loss closes typing, while REST may still supply the header.
        if (next === null) {
          reading.leftBeforeWriter = false;
          if (reading.refreshAfterPause) refresh(id, reading);
          continue;
        }
        if (
          !resumedReading &&
          !reading.leftBeforeWriter &&
          reading.value.status === "denied"
        )
          publish(reading, loading);
        reading.leftBeforeWriter = false;
        invalidate(id);
      }
    },
  };
}

const accounts = new WeakMap<
  Account,
  ReturnType<typeof createChannelAudience>
>();

export function liveChannelAudience(account: Account) {
  let audience = accounts.get(account);
  if (!audience) {
    audience = createChannelAudience(account);
    accounts.set(account, audience);
  }
  return audience;
}
