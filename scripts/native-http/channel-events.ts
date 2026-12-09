import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { json } from "node:stream/consumers";
import { activityEventsFixture } from "./activity-events.ts";
import { appliedEventsFixture } from "./applied-events.ts";
import { actionFixture } from "./channel-event-actions.ts";
import { eventTextFrame as frame, upgradeEventSocket } from "./event-socket.ts";

const fixtureId = "e".repeat(26);
const prefix = "/Event%20Site//";
export function eventFixture() {
  const visits: string[] = [];
  const applied = appliedEventsFixture(frame);
  const activity = activityEventsFixture(frame);
  const actions = actionFixture();
  const events = new EventEmitter();
  const arrived = once(events, "arrived");
  const closed = once(events, "closed");
  let delivery: Duplex | undefined;
  let accepted = 0;
  return {
    control(request: IncomingMessage, response: ServerResponse) {
      const path = request.url;
      if (activity.control(path, response)) return true;
      if (path === `${prefix}delivery/api/v4/posts`) {
        assert.equal(request.method, "POST");
        assert.equal(
          request.headers.authorization,
          "Bearer event-fixture-token",
        );
        const socket = delivery;
        assert(socket);
        void json(request).then((body) => {
          const post = body as Record<string, unknown>;
          assert.equal(post.channel_id, "c".repeat(26));
          assert.equal(post.root_id, "r".repeat(26));
          assert.equal(post.message, "fixture reply");
          const userId = "Abc01234567890123456789012";
          assert(typeof post.pending_post_id === "string");
          assert(post.pending_post_id.startsWith(`${userId}:`));
          accepted++;
          socket.write(
            frame(
              JSON.stringify({
                event: "posted",
                seq: 1,
                broadcast: { channel_id: post.channel_id },
                data: {
                  post: JSON.stringify({
                    ...post,
                    id: "p".repeat(26),
                    user_id: userId,
                    delete_at: 0,
                  }),
                },
              }),
            ),
          );
          response.destroy();
        });
        return true;
      }
      if (
        path !== "/event-handshake-arrived" &&
        path !== "/event-handshake-closed"
      )
        return false;
      void (path.endsWith("arrived") ? arrived : closed).then(() =>
        response.end("OK"),
      );
      return true;
    },
    upgrade(req: IncomingMessage, socket: Duplex) {
      const url = new URL(req.url ?? "", "https://fixture.test");
      assert.equal(req.method, "GET");
      assert.equal(req.headers.authorization, "Bearer event-fixture-token");
      assert.equal(req.headers.cookie, undefined);
      assert.equal(req.headers.upgrade, "websocket");
      const mode = url.pathname.slice(prefix.length).split("/")[0];
      assert.equal(url.pathname, prefix + mode + "/api/v4/websocket");
      if (mode.startsWith("activity") && activity.handshake(mode, url, socket))
        return;
      if (mode !== "applied" && !mode.startsWith("activity")) visits.push(mode);
      const resumed = url.searchParams.get("connection_id") === fixtureId;
      if (mode !== "applied" && !mode.startsWith("activity"))
        assert.equal(
          url.search,
          "?connection_id=" +
            (resumed ? fixtureId : "") +
            "&sequence_number=" +
            (resumed ? 1 : 0),
        );
      if (mode === "actions") {
        assert(!resumed);
        actions.upgrade(req, socket);
        return;
      }
      if (mode === "hold") {
        socket.once("close", () => events.emit("closed"));
        socket.on("end", () => socket.end());
        events.emit("arrived");
        return;
      }
      if (mode === "denied") {
        // Node detached this socket for Upgrade. It cannot serve another HTTP request.
        socket.end(
          "HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
        );
        return;
      }
      upgradeEventSocket(req, socket);
      if (mode.startsWith("activity")) {
        activity.frames(mode, socket);
        return;
      }
      if (mode === "applied") {
        applied.send(socket, url);
        return;
      }
      if (mode === "membership") {
        const me = "Abc01234567890123456789012";
        const peer = "b".repeat(26);
        const channel = "c".repeat(26);
        const team = "t".repeat(26);
        const messages = [
          { event: "hello", data: { connection_id: fixtureId }, broadcast: {} },
          {
            event: "user_added",
            data: { user_id: me, team_id: team },
            broadcast: { user_id: me, channel_id: channel },
          },
          {
            event: "user_added",
            data: { user_id: peer, team_id: "" },
            broadcast: { user_id: "", channel_id: channel },
          },
          {
            event: "user_removed",
            data: { user_id: peer, remover_id: peer },
            broadcast: { user_id: "", channel_id: channel },
          },
          {
            event: "user_removed",
            data: { channel_id: channel, remover_id: peer },
            broadcast: { user_id: me, channel_id: "" },
          },
          {
            event: "user_removed",
            data: { channel_id: channel, remover_id: me },
            broadcast: { user_id: peer, channel_id: "" },
          },
          {
            event: "user_removed",
            data: { channel_id: peer, user_id: me },
            broadcast: { user_id: me, channel_id: channel },
          },
          {
            event: "user_updated",
            data: { user_id: me, team_id: team },
            broadcast: { user_id: me, channel_id: channel },
          },
        ];
        for (const [seq, message] of messages.entries()) {
          if (!resumed || seq > 0)
            socket.write(frame(JSON.stringify({ ...message, seq })));
          if (!resumed && seq === 1) break;
        }
        return;
      }
      if (mode === "events" || mode === "delivery") {
        if (mode === "delivery") {
          assert(!resumed);
          delivery = socket;
        }
        const message = resumed
          ? {
              event: "posted",
              seq: 1,
              data: {
                post: JSON.stringify({
                  id: "p".repeat(26),
                  channel_id: "c".repeat(26),
                  root_id: "r".repeat(26),
                  message: "Private reply",
                }),
              },
              broadcast: { channel_id: "c".repeat(26) },
            }
          : {
              event: "hello",
              seq: 0,
              data: { connection_id: fixtureId },
              broadcast: {},
            };
        socket.write(frame(JSON.stringify(message)));
      } else if (mode === "closed") {
        socket.end(Buffer.from([0x88, 2, 0x03, 0xe8]));
      } else {
        assert.equal(mode, "malformed");
        socket.write(frame("not an event"));
      }
    },
    verify() {
      applied.verify();
      activity.verify();
      actions.verify();
      assert.equal(accepted, 1);
      assert.deepEqual(visits, [
        "delivery",
        "membership",
        "membership",
        "actions",
        "actions",
        "events",
        "events",
        "closed",
        "malformed",
        "denied",
        "hold",
        "events",
        "events",
      ]);
    },
  };
}
