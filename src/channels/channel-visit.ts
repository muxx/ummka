import {
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type {
  ChannelVisitReceipt,
  TeamSidebar,
} from "../mattermost/team-sidebar.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { workspaceFailure } from "./workspace-data.ts";

type View = Pick<WorkspaceConnection, "recordChannelVisit">;
type Receipt = (receipt: ChannelVisitReceipt | null, error?: unknown) => void;

// Mattermost records the current channel on the session. A delayed write for
// the previous route must settle before the next write is dispatched.
export function channelVisitQueue(account: View) {
  let tail = Promise.resolve();
  let intended: string | null = null;
  let active: string | null = null;
  let generation = 0;
  let marks = new Map<string, ChannelVisitReceipt>();
  const listeners = new Set<() => void>();
  return {
    snapshot: () => marks,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    select(
      teamId: string,
      channel: string | null,
      online: boolean,
      receipt: Receipt,
    ) {
      const target = channel === null ? null : teamId + "/" + channel;
      if (!online) {
        generation++;
        intended = null;
        return;
      }
      if (intended === target && (channel !== null || active === null)) return;
      intended = target;
      const request = ++generation;
      tail = tail.then(async () => {
        if (generation !== request || (channel === null && active === null))
          return;
        // A lost response can still have changed the server's active channel.
        if (channel !== null) active = channel;
        try {
          const mark = await account.recordChannelVisit(teamId, channel);
          active = channel;
          if (mark) {
            marks = new Map(marks).set(mark.channelId, mark);
            for (const listener of listeners) listener();
          }
          if (generation === request && channel !== null) receipt(mark);
        } catch (error) {
          if (generation === request) receipt(null, error);
        }
      });
    },
    get intended() {
      return intended;
    },
  };
}

const queues = new WeakMap<View, ReturnType<typeof channelVisitQueue>>();
function visits(account: View) {
  let queue = queues.get(account);
  if (!queue) {
    queue = channelVisitQueue(account);
    queues.set(account, queue);
  }
  return queue;
}
// A receipt changes only member counters. A concurrent catalog read still owns
// its categories, channel metadata, selection and access confirmation.
export function useVisitedSidebar(account: View, sidebar: TeamSidebar | null) {
  const queue = visits(account);
  const marks = useSyncExternalStore(queue.subscribe, queue.snapshot);
  return useMemo(() => {
    if (!sidebar || !marks.size) return sidebar;
    let changed = false;
    const channels = sidebar.data.channels.map((channel) => {
      const mark = marks.get(channel.id);
      if (
        !mark ||
        BigInt(mark.order) <= BigInt(sidebar.memberOrders?.[channel.id] ?? 0)
      )
        return channel;
      changed = true;
      return { ...channel, ...mark.counts };
    });
    return changed
      ? { ...sidebar, data: { ...sidebar.data, channels } }
      : sidebar;
  }, [sidebar, marks]);
}
function subscribeForeground(listener: () => void) {
  window.addEventListener("focus", listener);
  window.addEventListener("blur", listener);
  document.addEventListener("visibilitychange", listener);
  return () => {
    window.removeEventListener("focus", listener);
    window.removeEventListener("blur", listener);
    document.removeEventListener("visibilitychange", listener);
  };
}
const foreground = () =>
  document.visibilityState === "visible" && document.hasFocus();

export function useChannelVisit(
  account: View,
  teamId: string,
  channel: string | null,
  ready: boolean,
  online: boolean,
  sessionIssue: (issue: "session" | "unauthorized") => void,
) {
  const focused = useSyncExternalStore(subscribeForeground, foreground);
  const queue = useMemo(() => visits(account), [account]);
  const connected = useRef(online);
  const [failed, setFailed] = useState<{
    teamId: string;
    channel: string;
  } | null>(null);
  const receive = useEffectEvent(
    (_mark: ChannelVisitReceipt | null, error?: unknown) => {
      if (error !== undefined) {
        const problem = workspaceFailure(error, "network");
        if (problem === "session" || problem === "unauthorized")
          sessionIssue(problem);
        else if (channel) setFailed({ teamId, channel });
        return;
      }
      setFailed(null);
    },
  );
  const selected =
    focused && channel && (ready || queue.intended === teamId + "/" + channel)
      ? channel
      : null;
  useEffect(() => {
    connected.current = online;
    queue.select(teamId, selected, online, receive);
    if (!selected) setFailed(null);
  }, [queue, teamId, selected, online]);
  useEffect(
    () => () => queue.select(teamId, null, connected.current, () => {}),
    [queue, teamId],
  );
  return failed?.teamId === teamId &&
    failed.channel === channel &&
    channel &&
    online &&
    focused
    ? () => {
        queue.select(teamId, null, online, receive);
        queue.select(teamId, channel, online, receive);
        setFailed(null);
      }
    : null;
}
