import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ResponseError } from "../../vendor/mattermost/index.js";
import {
  accountThreadLevel,
  type OwnNotificationChange,
} from "../mattermost/channel-notifications";
import type { WorkspaceConnection } from "./use-workspace-read";
import { workspaceFailure } from "./workspace-data";

type Connection = Pick<
  WorkspaceConnection,
  "readOwnNotificationSettings" | "updateOwnNotification"
>;
export type NotificationValues = Awaited<
  ReturnType<Connection["readOwnNotificationSettings"]>
>;
type Change = {
  change: OwnNotificationChange;
  title: string;
  slow?: boolean;
  status: "pending" | "refused" | "verified" | "saved";
};

// Reopening a window waits for all the selections already committed by this account.
const confirmed = new WeakMap<Connection, NotificationValues>();
const writes = new WeakMap<Connection, Promise<void>>();

function displayValues(profile: NotificationValues, changes: Change[]) {
  const values = {
    ...profile,
    desktop: profile.desktop || "mention",
    push: profile.push || "mention",
    desktopThreads: accountThreadLevel(profile.desktopThreads),
    pushThreads: accountThreadLevel(profile.pushThreads),
    channel: profile.channel || "false",
  };
  for (const { change, status } of changes) {
    if (status !== "pending") continue;
    switch (change.kind) {
      case "sound":
        values.desktopSound = String(change.value !== "Off");
        if (change.value !== "Off")
          values.desktopNotificationSound = change.value;
        break;
      case "channel":
        values.channel = String(change.value);
        break;
      case "desktopThreads":
      case "pushThreads":
        values[change.kind] = change.value ? "all" : "mention";
        break;
      default:
        values[change.kind] = change.value;
    }
  }
  return values;
}

function canChange(
  kind: string,
  profile: NotificationValues | undefined,
  pushEnabled: boolean,
  collapsedThreads: boolean,
) {
  if ((kind === "push" || kind === "pushThreads") && !pushEnabled) return false;
  if (kind === "desktopThreads" || kind === "pushThreads") {
    const device = kind === "desktopThreads" ? "desktop" : "push";
    return collapsedThreads && (profile?.[device] || "mention") === "mention";
  }
  return true;
}

export function useAccountNotificationForm(
  connection: Connection,
  online: boolean,
  pushEnabled: boolean,
  collapsedThreads: boolean,
  sessionIssue: (issue: "session" | "unauthorized") => void,
) {
  const policy = useRef({ online, pushEnabled, collapsedThreads });
  useLayoutEffect(() => {
    policy.current = { online, pushEnabled, collapsedThreads };
  }, [online, pushEnabled, collapsedThreads]);
  const latestProfile = useRef<NotificationValues | undefined>(undefined);
  const observer = useRef<{
    connection: Connection;
    controller: AbortController;
  } | null>(null);
  const [snapshot, setSnapshot] = useState<{
    connection: Connection;
    profile?: NotificationValues;
  }>();
  const [changes, setChanges] = useState<Change[]>([]);
  const [attempt, setAttempt] = useState(0);
  const [ready, setReady] = useState(false);
  const readerReady = useRef(false);
  function markReady(value: boolean) {
    readerReady.current = value;
    setReady(value);
  }
  const [failed, setFailed] = useState(false);
  function accept(profile: NotificationValues) {
    latestProfile.current = profile;
    confirmed.set(connection, profile);
    setSnapshot({ connection, profile });
  }
  function readFailed(error: unknown) {
    latestProfile.current = undefined;
    const issue = workspaceFailure(error, "network");
    if (
      issue === "session" ||
      issue === "unauthorized" ||
      issue === "forbidden"
    ) {
      confirmed.delete(connection);
      setSnapshot({ connection });
    }
    markReady(false);
    if (issue === "session" || issue === "unauthorized") sessionIssue(issue);
    else setFailed(true);
  }
  useEffect(() => {
    const controller = new AbortController();
    observer.current = { connection, controller };
    latestProfile.current = undefined;
    setChanges([]);
    return () => controller.abort();
  }, [connection]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Each retry opens a new reader. The write observer lives until the panel changes account.
  useEffect(() => {
    const controller = new AbortController();
    markReady(false);
    setFailed(false);
    void (async () => {
      try {
        await writes.get(connection);
        if (controller.signal.aborted) return;
        const cached = confirmed.get(connection);
        if (cached) setSnapshot({ connection, profile: cached });
        if (!online) return;
        const profile = await connection.readOwnNotificationSettings(
          controller.signal,
        );
        if (!controller.signal.aborted) {
          accept(profile);
          markReady(true);
        }
      } catch (error) {
        if (!controller.signal.aborted) readFailed(error);
      }
    })();
    return () => {
      controller.abort();
    };
  }, [connection, online, attempt, sessionIssue]);
  const profile =
    snapshot?.connection === connection
      ? snapshot.profile
      : confirmed.get(connection);
  const disabled = !online || !ready || !profile;
  function save(change: OwnNotificationChange, title: string) {
    const active = observer.current;
    if (
      disabled ||
      !active ||
      active.connection !== connection ||
      active.controller.signal.aborted
    )
      return;
    const { signal } = active.controller;
    const entry: Change = { change, title, status: "pending" };
    setChanges((items) => [
      ...items.filter(
        (item) => item.status !== "pending" || item.change.kind !== change.kind,
      ),
      entry,
    ]);
    // A replacement on the same control starts a fresh delay, even in the write queue.
    const timer = window.setTimeout(() => {
      if (!signal.aborted)
        setChanges((items) =>
          items.map((item) =>
            item === entry ? { ...item, slow: true } : item,
          ),
        );
    }, 1000);
    function finish(status: Change["status"]) {
      setChanges((items) => {
        // A newer selection for the same field already owns its result.
        if (
          !items.some(
            (item) => item.status === "pending" && item.change === change,
          )
        )
          return items;
        return [
          ...items.filter(
            (item) =>
              item.change.kind !== change.kind &&
              (item.status === "pending" || item.status === "refused"),
          ),
          { ...entry, status },
        ];
      });
    }
    async function commit() {
      if (signal.aborted) return;
      const current = policy.current;
      if (
        !current.online ||
        !readerReady.current ||
        !latestProfile.current ||
        !canChange(
          change.kind,
          latestProfile.current,
          current.pushEnabled,
          current.collapsedThreads,
        )
      ) {
        finish("refused");
        return;
      }
      try {
        const profile = await connection.updateOwnNotification(change);
        if (signal.aborted) {
          confirmed.set(connection, profile);
          return;
        }
        accept(profile);
        finish("saved");
      } catch (error) {
        if (signal.aborted) return;
        const issue = workspaceFailure(error, "network");
        if (issue === "session" || issue === "unauthorized") {
          readFailed(error);
          return;
        }
        if (
          error instanceof ResponseError &&
          error.response.status >= 400 &&
          error.response.status < 500 &&
          error.response.status !== 408
        ) {
          finish("refused");
          return;
        }
        // A lost response can follow a successful write. Reconcile before another selection.
        try {
          const value = await connection.readOwnNotificationSettings(signal);
          if (!signal.aborted) {
            accept(value);
            finish("verified");
          }
        } catch (readError) {
          if (!signal.aborted) {
            setChanges((items) =>
              items.filter((item) => item.change !== change),
            );
            readFailed(readError);
          }
        }
      }
    }
    const previous = writes.get(connection);
    const task = previous ? previous.then(commit) : commit();
    writes.set(connection, task);
    void task.finally(() => {
      window.clearTimeout(timer);
      if (writes.get(connection) === task) writes.delete(connection);
    });
  }
  return {
    values: profile && displayValues(profile, changes),
    profile,
    available: (kind: string) =>
      canChange(kind, profile, pushEnabled, collapsedThreads),
    failed,
    disabled,
    retry: () => setAttempt((i) => i + 1),
    save,
    changes,
  };
}
