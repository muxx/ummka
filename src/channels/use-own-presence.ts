import { useLayoutEffect, useState, useSyncExternalStore } from "react";
import type { openAccountRestConnection } from "../mattermost/native-rest.ts";

type Presence = Awaited<
  ReturnType<typeof openAccountRestConnection>
>["presence"];
export type OwnPresence =
  | "online"
  | "away"
  | "dnd"
  | "invisible"
  | "offline"
  | "ooo";

export type OwnPresenceSource = {
  observer: Presence;
  userId: string;
  enabled: boolean;
  sessionIssue: (issue: "session" | "unauthorized") => void;
};

function onVisibility(changed: () => void) {
  document.addEventListener("visibilitychange", changed);
  return () => document.removeEventListener("visibilitychange", changed);
}

export function currentBadge(
  row: ReturnType<Presence["get"]>,
  self = true,
): OwnPresence | undefined {
  switch (row?.status) {
    case "online":
    case "away":
    case "dnd":
    case "ooo":
      return row.status;
    case "offline":
      return self && row.manual ? "invisible" : "offline";
    default:
      return undefined;
  }
}

export function useOwnPresence(source?: OwnPresenceSource) {
  const visible = useSyncExternalStore(
    onVisibility,
    () => document.visibilityState === "visible",
  );
  const { observer: presence, userId, sessionIssue, enabled } = source ?? {};
  const active = enabled === true && visible;
  const [result, setResult] = useState<{
    presence: Presence;
    userId: string;
    badge?: OwnPresence;
    ready: boolean;
  }>();
  useLayoutEffect(() => {
    setResult(undefined);
    if (!active || !presence || presence.closed || !userId || !sessionIssue)
      return;
    let watching = true;
    const update = (ready: boolean) => {
      const badge = currentBadge(presence.get(userId));
      setResult({ presence, userId, badge, ready });
    };
    // A cached badge can paint immediately. Commands require the current check.
    update(false);
    const stop = presence.watch([userId], (issue) => {
      if (!watching) return;
      update(!issue);
      if (issue === "session" || issue === "unauthorized") sessionIssue(issue);
    });
    presence.setActive(true);
    return () => {
      watching = false;
      stop();
      presence.setActive(false);
    };
  }, [active, presence, userId, sessionIssue]);
  return active &&
    result &&
    result.presence === presence &&
    result.userId === userId
    ? result
    : undefined;
}
