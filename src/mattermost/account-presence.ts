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

export function accountPresence(config: Configuration) {
  const api = new StatusApi(config);
  const watches = new Set<Watch>();
  const cache = new Map<string, UserPresence>();
  let wanted = new Set<string>();
  const queued = new Set<string>();
  let running: { ids: string[]; controller: AbortController } | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let active = false;
  let closed = false;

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
        values.set(row.userId, userPresence(row));
      }
      for (const id of ids) {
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
      if (ids.some((id) => watch.ids.has(id))) watch.changed(issue);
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
    get closed() {
      return closed;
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
