import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { ResponseError } from "../../vendor/mattermost/index.js";
import {
  accountThreadLevel,
  type OwnNotificationChange,
} from "../mattermost/channel-notifications";
import { desktopNotificationSound } from "../mattermost/desktop-notification-sound";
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
  id: number;
  change: OwnNotificationChange;
  title: string;
  slow?: boolean;
  status: "pending" | "refused" | "saved";
};

// Reopening a window waits for all the selections already committed by this account.
const confirmed = new WeakMap<Connection, NotificationValues>();
const writes = new WeakMap<Connection, Promise<void>>();
// Only the dispatched choice survives closing the panel. Queued work is cancelled.
type Issued = {
  entry: Change;
  started: number;
  result?: "saved" | "refused" | "unknown";
  verification?: { profile: NotificationValues } | { error: unknown };
};
const issued = new WeakMap<Connection, Issued>();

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

function readback(profile: NotificationValues, change: OwnNotificationChange) {
  if (change.kind === "sound") {
    const { enabled, melody } = desktopNotificationSound(profile, {});
    return (enabled ? melody : "Off") === change.value ? "saved" : "refused";
  }
  // An absent level is a suggestion, not a confirmed explicit choice.
  if (
    (change.kind === "desktop" || change.kind === "push") &&
    !profile[change.kind]
  )
    return "refused";
  const values = displayValues(profile, []);
  const expected =
    change.kind === "desktopThreads" || change.kind === "pushThreads"
      ? change.value
        ? "all"
        : "mention"
      : String(change.value);
  return values[change.kind] === expected ? "saved" : "refused";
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
  onSaveError: () => void,
  saved: (kind: string, title: string) => void,
) {
  const policy = useRef({ online, pushEnabled, collapsedThreads });
  useLayoutEffect(() => {
    policy.current = { online, pushEnabled, collapsedThreads };
  }, [online, pushEnabled, collapsedThreads]);
  const latestProfile = useRef<NotificationValues | undefined>(undefined);
  const observer = useRef<{
    connection: Connection;
    controller: AbortController;
    resume?: () => void;
  } | null>(null);
  const [snapshot, setSnapshot] = useState<{
    connection: Connection;
    profile?: NotificationValues;
  }>();
  const serial = useRef(0);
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
  const observePending = useCallback(
    (entry: Change, started: number, signal: AbortSignal) => {
      const delay = 1000 - (performance.now() - started);
      setChanges((items) => [
        ...items.filter(
          (item) =>
            item.status !== "pending" || item.change.kind !== entry.change.kind,
        ),
        delay > 0 ? entry : { ...entry, slow: true },
      ]);
      if (delay <= 0) return;
      return window.setTimeout(() => {
        if (!signal.aborted)
          setChanges((items) =>
            items.map((item) =>
              item === entry ? { ...item, slow: true } : item,
            ),
          );
      }, delay);
    },
    [],
  );
  useLayoutEffect(() => {
    const controller = new AbortController();
    observer.current = { connection, controller };
    latestProfile.current = undefined;
    setChanges([]);
    const current = issued.get(connection);
    const task = writes.get(connection);
    // Always listen for the result, even if this panel opens offline. Show
    // the cached value until reconnecting to a still-pending selection.
    if (current?.result && current.result !== "unknown") {
      serial.current = Math.max(serial.current, current.entry.id);
      setChanges([{ ...current.entry, status: current.result }]);
    } else if (current) {
      const active = observer.current;
      const { entry, started } = current;
      serial.current = Math.max(serial.current, entry.id);
      let timer: number | undefined;
      active.resume = () => {
        timer = observePending(entry, started, controller.signal);
      };
      void task?.finally(() => {
        // A lost reply leaves the signed read in charge of the result.
        if (current.result === "unknown") return;
        window.clearTimeout(timer);
        if (controller.signal.aborted) return;
        active.resume = undefined;
        setChanges(
          current.result ? [{ ...entry, status: current.result }] : [],
        );
      });
    }
    return () => controller.abort();
  }, [connection, observePending]);
  useLayoutEffect(() => {
    const active = observer.current;
    if (online && active?.connection === connection && active.resume) {
      active.resume();
      active.resume = undefined;
    }
  }, [connection, online]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Each retry opens a new reader. The write observer lives until the panel changes account.
  useEffect(() => {
    const controller = new AbortController();
    markReady(false);
    setFailed(false);
    void (async () => {
      try {
        const write = writes.get(connection);
        const pending = write && issued.get(connection);
        await write;
        if (controller.signal.aborted) return;
        const cached = confirmed.get(connection);
        if (cached) setSnapshot({ connection, profile: cached });
        if (!online) return;
        // A reopened panel waiting for a write shares its signed readback.
        const check = pending?.verification;
        if (check && "error" in check) throw check.error;
        const profile =
          check?.profile ??
          (await connection.readOwnNotificationSettings(controller.signal));
        if (!controller.signal.aborted) {
          accept(profile);
          const operation = issued.get(connection);
          if (operation?.result === "unknown") {
            const status = readback(profile, operation.entry.change);
            operation.result = status;
            setChanges((items) => [
              ...items.filter(
                (item) => item.change.kind !== operation.entry.change.kind,
              ),
              { ...operation.entry, status },
            ]);
          }
          markReady(true);
        }
      } catch (error) {
        if (controller.signal.aborted) return;
        const operation = issued.get(connection);
        if (operation?.result === "unknown")
          setChanges((items) =>
            items.filter((item) => item.change !== operation.entry.change),
          );
        readFailed(error);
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
  // Consume a settled outcome only once a panel has rendered it. The user
  // may leave and return entirely between dispatch and the next read.
  useEffect(() => {
    const current = issued.get(connection);
    if (
      profile &&
      current?.result &&
      changes.some(
        (item) =>
          item.change === current.entry.change &&
          item.status === current.result,
      )
    )
      issued.delete(connection);
  }, [connection, profile, changes]);
  useLayoutEffect(() => {
    if (!profile || !changes.some((item) => item.status !== "pending")) return;
    for (const item of changes) {
      if (item.status === "saved") saved(item.change.kind, item.title);
      else if (item.status === "refused") onSaveError();
    }
    setChanges((items) => items.filter((item) => item.status === "pending"));
  }, [profile, changes, onSaveError, saved]);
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
    const entry: Change = {
      id: ++serial.current,
      change,
      title,
      status: "pending",
    };
    const started = performance.now();
    const timer = observePending(entry, started, signal);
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
    const commit = async () => {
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
        // This queued choice superseded the previous request even though
        // policy now prevents sending it.
        if (issued.get(connection)?.entry.change.kind === change.kind)
          issued.delete(connection);
        finish("refused");
        return;
      }
      const operation: Issued = { entry, started };
      issued.set(connection, operation);
      try {
        const profile = await connection.updateOwnNotification(change);
        operation.result = "saved";
        if (signal.aborted) {
          confirmed.set(connection, profile);
          return;
        }
        accept(profile);
        finish("saved");
      } catch (error) {
        const issue = workspaceFailure(error, "network");
        if (issue === "session" || issue === "unauthorized") {
          if (!signal.aborted) readFailed(error);
          return;
        }
        if (
          error instanceof ResponseError &&
          error.response.status >= 400 &&
          error.response.status < 500 &&
          error.response.status !== 408
        ) {
          // The account reporter outlives this section. A detached write
          // has no remaining queued choice and must not replay on return.
          if (signal.aborted) onSaveError();
          else {
            operation.result = "refused";
            finish("refused");
          }
          return;
        }
        operation.result = "unknown";
        // A lost response can follow a successful write. Reconcile before another selection.
        try {
          // The connection owns verification even after the section closes.
          const value = await connection.readOwnNotificationSettings();
          operation.verification = { profile: value };
          operation.result = readback(value, change);
          if (signal.aborted) {
            confirmed.set(connection, value);
            if (operation.result === "refused") {
              operation.result = undefined;
              onSaveError();
            }
          } else {
            accept(value);
            finish(operation.result);
          }
        } catch (readError) {
          operation.verification = { error: readError };
          if (!signal.aborted) {
            setChanges((items) =>
              items.filter((item) => item.change !== change),
            );
            readFailed(readError);
          }
        }
      } finally {
        if (signal.aborted && operation.result === "saved") {
          saved(change.kind, title);
          operation.result = undefined;
        }
      }
    };
    const previous = writes.get(connection);
    const task = previous ? previous.then(commit) : commit();
    writes.set(connection, task);
    void task.finally(() => {
      window.clearTimeout(timer);
      const current = issued.get(connection);
      if (current?.entry === entry && !current.result)
        issued.delete(connection);
      if (writes.get(connection) === task) writes.delete(connection);
    });
  }
  return {
    values: profile && displayValues(profile, changes),
    profile,
    available: (kind: string) =>
      canChange(kind, profile, pushEnabled, collapsedThreads),
    failed:
      failed &&
      (issued.get(connection)?.result === "unknown" ? "check" : "retry"),
    disabled,
    retry: () => setAttempt((i) => i + 1),
    save,
    changes,
  };
}
