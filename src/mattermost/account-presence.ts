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
type Watch = { ids: Set<string>; changed: (issue?: Issue) => void };

const batchSize = 200;
const refreshInterval = 60_000;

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
  let running: { ids: string[]; controller: AbortController } | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let active = false;
  let closed = false;
  let ownRevision = 0;
  let writing: AbortController | undefined;

  function cancelRead() {
    // Native fetch acknowledges cancellation before releasing the request slot.
    running?.controller.abort();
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
    stop();
    cache.clear();
    wanted.clear();
    const previous = [...watches];
    watches.clear();
    for (const watch of previous) watch.changed(issue);
  }

  async function readNext() {
    if (!active || closed || running || !queued.size) return;
    const ids: string[] = [];
    for (const id of queued) {
      queued.delete(id);
      ids.push(id);
      if (ids.length === batchSize) break;
    }
    const readRevision = ownRevision;
    // A completed PUT supersedes only the owner's row in an earlier batch.
    const relevant = (id: string) =>
      id !== ownerId || readRevision === ownRevision;
    const request = { ids, controller: new AbortController() };
    running = request;
    const { signal } = request.controller;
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
        if (relevant(row.userId)) values.set(row.userId, userPresence(row));
      }
      for (const id of ids) {
        if (!relevant(id)) continue;
        const value = values.get(id);
        if (value) cache.set(id, value);
        else cache.delete(id);
      }
    } catch (error) {
      // The generated client rejects a non-2xx reply as soon as it reads headers.
      if (error instanceof ResponseError) await releaseErrorBody(error);
      if (signal.aborted) return;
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
        watch.changed(issue);
    }
  }

  function update() {
    const previous = wanted;
    wanted = new Set();
    for (const watch of watches) {
      for (const id of watch.ids) wanted.add(id);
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

  return {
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
      try {
        const row = userPresence(
          await api.updateUserStatus(
            {
              userId: ownerId,
              updateUserStatusRequest: {
                userId: ownerId,
                status: choice.status,
                dndEndTime: choice.dndEndTime,
              },
            },
            { signal: cancel },
          ),
        );
        cancel.throwIfAborted();
        if (row.userId !== ownerId || row.status !== choice.status)
          throw TypeError("Mattermost confirmed a different presence update.");
        ownRevision++;
        cache.set(ownerId, row);
        for (const watch of watches)
          if (watch.ids.has(ownerId)) watch.changed();
        return row;
      } catch (error) {
        cancel.throwIfAborted();
        // Keep ordinary HTTP error bodies available to the caller.
        if (error instanceof ResponseError) {
          if (error.response.status === 401) close("unauthorized");
        } else if (directoryProblem(error) === "session") {
          close("session");
        }
        throw error;
      } finally {
        writing = undefined;
      }
    },
    get(userId: string) {
      return cache.get(userId);
    },
    watch(ids: readonly string[], changed: Watch["changed"]) {
      if (closed) throw Error("Mattermost presence observation is closed.");
      if (!ids.every(isMattermostId))
        throw TypeError("Invalid Mattermost presence user ID.");
      const watch: Watch = { ids: new Set(ids), changed };
      watches.add(watch);
      update();
      return () => {
        if (watches.delete(watch)) update();
      };
    },
    setActive(value: boolean) {
      if (closed || active === value) return;
      active = value;
      update();
    },
    close: () => close(),
  };
}
