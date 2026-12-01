import assert from "node:assert/strict";
import { type EventEmitter, once } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import { json } from "node:stream/consumers";
import {
  attemptLocation,
  delayedAckScheduleMessage,
  interruptedScheduleMessage,
  nextScheduleMessage,
  originalManualSelection,
  originalScheduleMessage,
  originalScheduleTime,
  presetScheduleMessage,
} from "../webview-check/schedule-attempt.ts";

export function scheduleAttemptFixture(events: EventEmitter, user: string) {
  const { teamId, channelId, rootId } = attemptLocation;
  const createPath = "/team/chat/api/v4/posts/schedule";
  const getPath = `/team/chat/api/v4/posts/scheduled/team/${teamId}`;
  const preferencePath = "/team/chat/api/v4/users/me/preferences";
  const directoryPaths = [
    "/team/chat/api/v4/users/me/teams",
    "/team/chat/api/v4/users/me/teams/members",
  ];
  const directoryReads = new Map(directoryPaths.map((path) => [path, 0]));
  const sequence: string[] = [];
  const posts: Record<string, unknown>[] = [];
  let running = false;
  let finished = false;
  let gets = 0;
  let preferenceWrites = 0;
  let preferenceReads = 0;
  let preference: object | undefined;
  let heldRecoveryCheck: "directory" | "standalone" | undefined;
  function recentPreference(step: number) {
    return {
      user_id: user,
      category: "scheduled_posts",
      name: "recently_used_custom_time",
      value: JSON.stringify({
        timestamp: originalScheduleTime + 60_000 * step,
        update_at: originalManualSelection + step,
      }),
    };
  }
  function reply(res: ServerResponse, rows: object[]) {
    res
      .writeHead(200, { "Content-Type": "application/json" })
      .end(JSON.stringify({ [teamId]: rows }));
  }
  async function wait(name: string) {
    const release = once(events, `release-schedule-attempt-${name}`);
    events.emit(`schedule-attempt-${name}-received`);
    await release;
  }
  return {
    control(name: string) {
      if (name === "start") {
        assert(!running && !finished);
        running = true;
      } else if (name === "finish") {
        assert(running);
        running = false;
        finished = true;
      } else if (name === "newer") {
        assert(running && preferenceWrites === 3);
        preference = recentPreference(7);
      } else if (name === "remove-preference") {
        assert(running && preferenceReads === 7);
        preference = undefined;
      } else if (name === "remove-after-write") {
        assert(running && preferenceReads === 10 && preferenceWrites === 4);
        preference = undefined;
      } else if (
        name === "hold-stale-directory" ||
        name === "hold-stale-standalone"
      ) {
        assert(running && !heldRecoveryCheck);
        heldRecoveryCheck =
          name === "hold-stale-directory" ? "directory" : "standalone";
        if (heldRecoveryCheck === "directory") preference = undefined;
      } else if (name === "stale-directory" || name === "stale-standalone") {
        const step = name === "stale-directory" ? 10 : 11;
        assert(running && !heldRecoveryCheck && preferenceWrites === step - 4);
        preference = recentPreference(step);
        events.emit(`release-schedule-attempt-${name}`);
      } else {
        assert(
          running &&
            [
              "first",
              "empty",
              "late",
              "next",
              "reconcile",
              "held-ack",
              "ack-refresh",
              "overlapping-put",
              "overlapping-catalog",
            ].includes(name),
        );
        events.emit(`release-schedule-attempt-${name}`);
      }
    },
    async handle(
      req: IncomingMessage,
      res: ServerResponse,
      url: URL,
      directoryResponse: (path: string) => unknown,
    ) {
      if (
        !running ||
        ![createPath, getPath, preferencePath, ...directoryPaths].includes(
          url.pathname,
        )
      )
        return false;
      assert.equal(
        req.headers.authorization,
        "Bearer fixture-prefixed-session",
      );
      assert.equal(req.headers.cookie, undefined);
      if (directoryReads.has(url.pathname)) {
        const read = directoryReads.get(url.pathname) ?? 0;
        directoryReads.set(url.pathname, read + 1);
        assert.equal(req.method, "GET");
        assert.equal(url.search, "");
        const body = directoryResponse(url.pathname);
        assert(Array.isArray(body));
        res
          .writeHead(200, { "Content-Type": "application/json" })
          .end(JSON.stringify(body));
      } else if (url.pathname === preferencePath) {
        assert.equal(url.search, "");
        if (req.method === "GET") {
          ++preferenceReads;
          if (heldRecoveryCheck) {
            const mode = heldRecoveryCheck;
            const captured = preference;
            heldRecoveryCheck = undefined;
            sequence.push(`GET reconnect preference (held ${mode})`);
            await wait(`stale-${mode}`);
            res
              .writeHead(200, { "Content-Type": "application/json" })
              .end(JSON.stringify(captured ? [captured] : []));
          } else if (preferenceReads === 4) {
            const captured = recentPreference(5);
            preference = undefined;
            sequence.push("GET preference check (held)");
            await wait("reconcile");
            res
              .writeHead(200, { "Content-Type": "application/json" })
              .end(JSON.stringify([captured]));
          } else if (preferenceReads === 12) {
            const captured = preference;
            sequence.push("GET preferences after ACK (held)");
            await wait("ack-refresh");
            res
              .writeHead(200, { "Content-Type": "application/json" })
              .end(JSON.stringify(captured ? [captured] : []));
          } else if (preferenceReads === 14) {
            const captured = preference;
            sequence.push("GET preferences started during PUT (held)");
            await wait("overlapping-catalog");
            res
              .writeHead(200, { "Content-Type": "application/json" })
              .end(JSON.stringify(captured ? [captured] : []));
          } else {
            if (preferenceReads === 6) preference = recentPreference(2);
            if (preferenceReads === 7) preference = recentPreference(5);
            sequence.push("GET preference");
            res
              .writeHead(200, { "Content-Type": "application/json" })
              .end(JSON.stringify(preference ? [preference] : []));
          }
        } else {
          assert.equal(req.method, "PUT");
          const step = [0, 2, 4, 8, 9, 10, 11][preferenceWrites++];
          assert(step !== undefined, "Unexpected recovered preference PUT");
          const wanted = recentPreference(step);
          assert.deepEqual(await json(req), [wanted]);
          sequence.push(`PUT preference ${step}`);
          if (step === 8) {
            preference = wanted;
            await wait("held-ack");
            res
              .writeHead(200, { "Content-Type": "application/json" })
              .end(JSON.stringify({ status: "OK" }));
          } else if (step === 9) {
            await wait("overlapping-put");
            preference = wanted;
            res
              .writeHead(200, { "Content-Type": "application/json" })
              .end(JSON.stringify({ status: "OK" }));
          } else {
            if (step < 4) preference = wanted;
            req.socket.destroy();
            if (step === 0)
              events.emit("schedule-attempt-recovery-put-received");
          }
        }
      } else if (url.pathname === createPath) {
        assert.equal(req.method, "POST");
        assert.equal(url.search, "");
        const draft = (await json(req)) as Record<string, unknown>;
        const steps = [
          [originalScheduleMessage, "first"],
          [nextScheduleMessage, "next"],
          [presetScheduleMessage, "preset"],
          [interruptedScheduleMessage, "interrupted"],
          [delayedAckScheduleMessage, "ack-source"],
        ] as const;
        const step = steps[posts.length];
        assert(step, "Unexpected schedule POST");
        const [message, name] = step;
        const { id } = draft;
        assert.equal(typeof id, "string");
        assert.match(String(id), /^[a-z0-9]{26}$/u);
        assert(!posts.some((post) => post.id === id), "Repeated schedule ID");
        assert.deepEqual(draft, {
          id,
          channel_id: channelId,
          root_id: rootId,
          scheduled_at:
            name === "ack-source"
              ? originalScheduleTime + 480_000
              : originalScheduleTime,
          message,
          file_ids: [],
        });
        posts.push({
          ...draft,
          user_id: user,
          create_at: 7200,
          update_at: 7200,
        });
        sequence.push(`POST ${name}`);
        if (
          name === "preset" ||
          name === "interrupted" ||
          name === "ack-source"
        ) {
          res
            .writeHead(201, { "Content-Type": "application/json" })
            .end(JSON.stringify(posts.at(-1)));
        } else {
          await wait(name);
          req.socket.destroy();
        }
      } else {
        assert.equal(req.method, "GET");
        assert.equal(url.search, "?includeDirectChannels=false");
        sequence.push("GET");
        assert(posts[0]);
        switch (++gets) {
          case 1:
            reply(res, []);
            break;
          case 2:
            await wait("empty");
            reply(res, []);
            break;
          case 3:
            reply(res, [{ ...posts[0], id: "f".repeat(26) }]);
            break;
          case 4:
            await wait("late");
            reply(res, [posts[0]]);
            break;
          case 5:
            assert(posts[1]);
            reply(res, posts);
            break;
          default:
            assert.fail("Unexpected signed schedule GET");
        }
      }
      return true;
    },
    verify() {
      assert(finished, "Missing the signed schedule attempt scenario");
      assert.deepEqual([...directoryReads.values()], [3, 3]);
      assert.deepEqual(sequence, [
        "POST first",
        "GET",
        "GET",
        "GET",
        "GET",
        "POST next",
        "GET",
        "GET preference",
        "PUT preference 0",
        "GET preference",
        "PUT preference 2",
        "GET preference",
        "PUT preference 4",
        "GET preference check (held)",
        "GET preference",
        "GET preference",
        "GET preference",
        "GET preference",
        "POST preset",
        "POST interrupted",
        "GET preference",
        "POST ack-source",
        "GET preference",
        "PUT preference 8",
        "GET preference",
        "GET preferences after ACK (held)",
        "GET preference",
        "PUT preference 9",
        "GET preferences started during PUT (held)",
        "GET preference",
        "PUT preference 10",
        "GET reconnect preference (held directory)",
        "GET preference",
        "GET preference",
        "PUT preference 11",
        "GET reconnect preference (held standalone)",
        "GET preference",
        "GET preference",
      ]);
      console.log(
        "Signed schedule attempts verified live reservation, exact IDs, manual choice recovery, lost and delayed preference acknowledgements, ordered reconciliation and stale-write rejection.",
      );
    },
  };
}
