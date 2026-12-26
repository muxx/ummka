import {
  type Configuration,
  ResponseError,
  type Status,
  StatusApi,
} from "../../vendor/mattermost/index.js";
import {
  directoryProblem,
  releaseErrorBody,
} from "./account-directory-error.ts";
import { isMattermostId, isMattermostTime } from "./model-fields.ts";

export type OwnPresenceChoice =
  | { status: "online" | "away" | "offline"; dndEndTime?: never }
  | { status: "dnd"; dndEndTime?: number };

type UserPresence = Readonly<Required<Status>>;
type Issue = "network" | "failed" | "unauthorized" | "session";
type Watch = {
  poll: boolean;
  ids: Set<string>;
  changed: (issue?: Issue) => void;
};
type Readback = {
  controller: AbortController;
  signal: AbortSignal;
  finish: (outcome: { row: UserPresence } | { error: unknown }) => void;
};

const batchSize = 200;
const refreshInterval = 60_000;

function notify(watch: Watch, issue?: Issue) {
  try {
    watch.changed(issue);
  } catch (error) {
    console.error("Mattermost presence subscriber failed.", error);
  }
}

function userPresence(row: Status): UserPresence {
  if (
    !isMattermostId(row.userId) ||
    typeof row.status !== "string" ||
    !row.status ||
    typeof row.manual !== "boolean" ||
    !isMattermostTime(row.lastActivityAt, 0) ||
    !isMattermostTime(row.dndEndTime, 0)
  )
    throw TypeError("Invalid Mattermost user status.");
  return {
    userId: row.userId,
    status: row.status,
    manual: row.manual,
    lastActivityAt: row.lastActivityAt,
    dndEndTime: row.dndEndTime,
  };
}

export function accountPresence(config: Configuration, ownerId: string) {
  const api = new StatusApi(config);
  const watches = new Set<Watch>();
  const cache = new Map<string, UserPresence>();
  let wanted = new Set<string>();
  const queued = new Set<string>();
  let running:
    | { ids: string[]; controller: AbortController; explicit: boolean }
    | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let active = false;
  let closed = false;
  let ownRevision = 0;
  let writing: AbortController | undefined;
  let readback: Readback | undefined;

  function cancelRead() {
    // Native fetch acknowledges cancellation before releasing the request slot.
    if (!running?.explicit) running?.controller.abort();
  }

  function stop() {
    clearInterval(timer);
    timer = undefined;
    queued.clear();
    cancelRead();
  }

  function close(issue?: Issue) {
    if (closed) return;
    closed = true;
    writing?.abort();
    readback?.controller.abort();
    running?.controller.abort();
    stop();
    cache.clear();
    wanted.clear();
    const previous = [...watches];
    watches.clear();
    for (const watch of previous) notify(watch, issue);
  }

  async function readNext() {
    const verify = readback;
    if (closed || running || (!verify && (!active || !queued.size))) return;
    const ids: string[] = [];
    if (verify) {
      queued.delete(ownerId);
      ids.push(ownerId);
    } else {
      for (const id of queued) {
        queued.delete(id);
        ids.push(id);
        if (ids.length === batchSize) break;
      }
    }
    const readRevision = ownRevision;
    // A completed PUT supersedes only the owner's row in an earlier batch.
    const relevant = (id: string) =>
      id !== ownerId || readRevision === ownRevision;
    const request = {
      ids,
      controller: verify?.controller ?? new AbortController(),
      explicit: Boolean(verify),
    };
    running = request;
    const signal = verify?.signal ?? request.controller.signal;
    let issue: Issue | undefined;
    try {
      const rows = await api.getUsersStatusesByIds(
        { requestBody: ids },
        { signal },
      );
      if (signal.aborted) return;
      const requested = new Set(ids);
      const values = new Map<string, UserPresence>();
      for (const row of rows) {
        if (!row?.userId || !requested.has(row.userId))
          throw TypeError("Unexpected Mattermost presence owner.");
        if (verify || relevant(row.userId))
          values.set(row.userId, userPresence(row));
      }
      if (verify && (rows.length !== 1 || !values.has(ownerId)))
        throw TypeError("Mattermost did not return the owning user's status.");
      for (const id of ids) {
        if (!relevant(id)) continue;
        const value = values.get(id);
        if (value) cache.set(id, value);
        else cache.delete(id);
      }
      if (verify) {
        // A PUT that completed after this request started owns the newer row.
        const current = cache.get(ownerId);
        if (!current)
          throw TypeError("Mattermost did not confirm own presence.");
        verify.finish({ row: current });
      }
    } catch (error) {
      // The generated client rejects a non-2xx reply as soon as it reads headers.
      if (error instanceof ResponseError) await releaseErrorBody(error);
      verify?.finish({ error });
      if (
        signal.aborted &&
        !(error instanceof ResponseError && error.response.status === 401)
      )
        return;
      const problem = directoryProblem(error);
      if (problem === "unauthorized" || problem === "session") {
        close(problem);
        return;
      }
      issue = problem.issue === "network" ? "network" : "failed";
    } finally {
      running = undefined;
      queueMicrotask(() => void readNext());
    }
    for (const watch of watches) {
      if (ids.some((id) => relevant(id) && watch.ids.has(id)))
        notify(watch, issue);
    }
  }

  function update() {
    const previous = wanted;
    wanted = new Set();
    for (const watch of watches) {
      if (watch.poll) for (const id of watch.ids) wanted.add(id);
    }
    if (!active || !wanted.size) {
      stop();
      return;
    }
    if (!timer) {
      timer = setInterval(() => {
        if (running || queued.size) return;
        for (const id of wanted) queued.add(id);
        void readNext();
      }, refreshInterval);
      for (const id of wanted) queued.add(id);
    } else {
      for (const id of queued) if (!wanted.has(id)) queued.delete(id);
      if (running?.ids.some((id) => !wanted.has(id))) {
        for (const id of running.ids) if (wanted.has(id)) queued.add(id);
        cancelRead();
      }
      for (const id of wanted) if (!previous.has(id)) queued.add(id);
    }
    queueMicrotask(() => void readNext());
  }

  function subscribe(
    ids: readonly string[],
    changed: Watch["changed"],
    poll: boolean,
  ) {
    if (closed) throw Error("Mattermost presence observation is closed.");
    if (!ids.every(isMattermostId))
      throw TypeError("Invalid Mattermost presence user ID.");
    const watch: Watch = { ids: new Set(ids), changed, poll };
    watches.add(watch);
    if (poll) update();
    return () => {
      if (watches.delete(watch) && poll) update();
    };
  }

  return {
    get closed() {
      return closed;
    },
    async refreshOwn(signal?: AbortSignal) {
      signal?.throwIfAborted();
      if (closed) throw "unknown_connection";
      if (readback) throw Error("A presence check is already in progress.");
      const controller = new AbortController();
      const cancel = signal
        ? AbortSignal.any([signal, controller.signal])
        : controller.signal;
      return new Promise<UserPresence>((resolve, reject) => {
        function onAbort() {
          pending.finish({ error: cancel.reason });
        }
        const pending: Readback = {
          controller,
          signal: cancel,
          finish(outcome) {
            if (readback !== pending) return;
            readback = undefined;
            cancel.removeEventListener("abort", onAbort);
            if ("row" in outcome) resolve(outcome.row);
            else reject(outcome.error);
          },
        };
        readback = pending;
        cancel.addEventListener("abort", onAbort, { once: true });
        queueMicrotask(() => void readNext());
      });
    },
    async setOwn(choice: OwnPresenceChoice, signal?: AbortSignal) {
      signal?.throwIfAborted();
      if (closed) throw "unknown_connection";
      if (
        !choice ||
        !["online", "away", "offline", "dnd"].includes(choice.status) ||
        (choice.dndEndTime !== undefined &&
          (choice.status !== "dnd" || !isMattermostTime(choice.dndEndTime, 0)))
      )
        throw TypeError("Invalid Mattermost presence choice.");
      if (writing) throw Error("A presence update is already in progress.");
      const request = new AbortController();
      writing = request;
      const cancel = signal
        ? AbortSignal.any([signal, request.signal])
        : request.signal;
      let row: UserPresence;
      try {
        const response = await api.updateUserStatus(
          {
            userId: ownerId,
            updateUserStatusRequest: {
              userId: ownerId,
              status: choice.status,
              dndEndTime: choice.dndEndTime,
            },
          },
          { signal: cancel },
        );
        cancel.throwIfAborted();
        row = userPresence(response);
        if (row.userId !== ownerId || row.status !== choice.status)
          throw TypeError("Mattermost confirmed a different presence update.");
      } catch (error) {
        if (
          !closed &&
          error instanceof ResponseError &&
          error.response.status === 401
        ) {
          close("unauthorized");
          throw error;
        }
        if (cancel.aborted && error instanceof ResponseError)
          void releaseErrorBody(error);
        cancel.throwIfAborted();
        // Keep ordinary HTTP error bodies available to the caller.
        if (
          !(error instanceof ResponseError) &&
          directoryProblem(error) === "session"
        )
          close("session");
        throw error;
      } finally {
        writing = undefined;
      }
      ownRevision++;
      cache.set(ownerId, row);
      for (const watch of [...watches]) {
        if (watches.has(watch) && watch.ids.has(ownerId)) notify(watch);
      }
      return row;
    },
    get(userId: string) {
      return cache.get(userId);
    },
    watch(ids: readonly string[], changed: Watch["changed"]) {
      return subscribe(ids, changed, true);
    },
    observeCache(id: string, changed: () => void) {
      return subscribe([id], () => changed(), false);
    },
    setActive(value: boolean) {
      if (closed || active === value) return;
      active = value;
      update();
    },
    close: () => close(),
  };
}
