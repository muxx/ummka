import assert from "node:assert/strict";
import { type EventEmitter, once } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import { json } from "node:stream/consumers";
import {
  attemptLocation,
  nextScheduleMessage,
  originalScheduleMessage,
  originalScheduleTime,
} from "../webview-check/schedule-attempt.ts";

export function scheduleAttemptFixture(events: EventEmitter, user: string) {
  const { teamId, channelId, rootId } = attemptLocation;
  const createPath = "/team/chat/api/v4/posts/schedule";
  const getPath = `/team/chat/api/v4/posts/scheduled/team/${teamId}`;
  const sequence: string[] = [];
  const posts: Record<string, unknown>[] = [];
  let running = false;
  let finished = false;
  let gets = 0;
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
      } else {
        assert(running && ["first", "empty", "late", "next"].includes(name));
        events.emit(`release-schedule-attempt-${name}`);
      }
    },
    async handle(req: IncomingMessage, res: ServerResponse, url: URL) {
      if (!running || ![createPath, getPath].includes(url.pathname))
        return false;
      assert.equal(
        req.headers.authorization,
        "Bearer fixture-prefixed-session",
      );
      assert.equal(req.headers.cookie, undefined);
      if (url.pathname === createPath) {
        assert.equal(req.method, "POST");
        assert.equal(url.search, "");
        const draft = (await json(req)) as Record<string, unknown>;
        const next = posts.length === 1;
        assert(posts.length < 2, "Unexpected schedule POST");
        const { id } = draft;
        assert.equal(typeof id, "string");
        assert.match(String(id), /^[a-z0-9]{26}$/u);
        assert.notEqual(id, posts[0]?.id);
        assert.deepEqual(draft, {
          id,
          channel_id: channelId,
          root_id: rootId,
          scheduled_at: originalScheduleTime + (next ? 60_000 : 0),
          message: next ? nextScheduleMessage : originalScheduleMessage,
          file_ids: [],
        });
        posts.push({
          ...draft,
          user_id: user,
          create_at: 7200,
          update_at: 7200,
        });
        sequence.push(next ? "POST replacement" : "POST first");
        await wait(next ? "next" : "first");
        req.socket.destroy();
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
      assert.deepEqual(sequence, [
        "POST first",
        "GET",
        "GET",
        "GET",
        "GET",
        "POST replacement",
        "GET",
      ]);
      console.log(
        "Signed schedule attempts verified live reservation, empty/late/exact reads, new ID and original draft ownership.",
      );
    },
  };
}
