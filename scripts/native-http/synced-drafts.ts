import assert from "node:assert/strict";
import type { EventEmitter } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { json } from "node:stream/consumers";
import { eventTextFrame, upgradeEventSocket } from "./event-socket.ts";

export function syncedDraftsFixture(events: EventEmitter, userId: string) {
  const prefix = "/synced-drafts/api/v4";
  const team = "t".repeat(26);
  const channel = "c".repeat(26);
  const root = "r".repeat(26);
  const socketId = "d".repeat(26);
  let reads = 0;
  let sockets = 0;
  const requests: string[] = [];
  const held = ["synced-draft-user-abort", "synced-draft-owner-close"];
  function signed(req: IncomingMessage) {
    assert.equal(req.headers.authorization, "Bearer fixture-synced-drafts");
    assert.equal(req.headers.cookie, undefined);
  }
  function respond(res: ServerResponse, body: unknown, status = 200) {
    res
      .writeHead(status, { "Content-Type": "application/json" })
      .end(JSON.stringify(body));
  }
  function draft(message: string) {
    return {
      user_id: userId,
      channel_id: channel,
      root_id: root,
      message,
      create_at: 100,
      update_at: 200,
      delete_at: 0,
    };
  }
  return {
    async handle(req: IncomingMessage, res: ServerResponse, url: URL) {
      if (!url.pathname.startsWith(`${prefix}/`)) return false;
      signed(req);
      const path = url.pathname.slice(prefix.length);
      requests.push(`${req.method} ${path}`);
      if (path === "/config/client") {
        assert.equal(req.method, "GET");
        assert.equal(url.search, "?format=old");
        respond(res, { AllowSyncedDrafts: "true", WebsocketURL: "" });
      } else if (path === "/license/client") {
        assert.equal(req.method, "GET");
        respond(res, { IsLicensed: "false" });
      } else if (path === "/users/me/preferences") {
        assert.equal(req.method, "GET");
        respond(res, null);
      } else if (path === `/users/me/teams/${team}/drafts`) {
        assert.equal(req.method, "GET");
        const index = ++reads;
        if (index === 1) respond(res, null);
        else if (index === 4) respond(res, [draft("New connection snapshot")]);
        else {
          const name = held[index - 2];
          assert.ok(name);
          res.once("close", () => events.emit(`${name}-closed`));
          events.emit(`${name}-received`);
        }
      } else if (path === "/drafts") {
        assert.equal(req.method, "POST");
        assert.equal(req.headers["connection-id"], socketId);
        assert.deepEqual(await json(req), {
          channel_id: channel,
          root_id: root,
          message: "Signed server draft",
          create_at: 100,
        });
        respond(res, draft("Signed server draft"), 201);
      } else {
        assert.equal(path, `/users/me/channels/${channel}/drafts/${root}`);
        assert.equal(req.method, "DELETE");
        assert.equal(req.headers["connection-id"], undefined);
        respond(res, { status: "OK" });
      }
      return true;
    },
    upgrade(req: IncomingMessage, socket: Duplex) {
      const url = new URL(req.url ?? "/", "https://localhost");
      if (url.pathname !== `${prefix}/websocket`) return false;
      signed(req);
      assert.equal(url.search, "?connection_id=&sequence_number=0");
      assert.equal(++sockets, 1);
      upgradeEventSocket(req, socket);
      socket.write(
        Buffer.concat([
          eventTextFrame(
            JSON.stringify({
              event: "hello",
              seq: 0,
              data: { connection_id: socketId },
              broadcast: {},
            }),
          ),
          eventTextFrame(
            JSON.stringify({
              event: "post_edited",
              seq: 1,
              broadcast: { channel_id: channel },
              data: {
                post: JSON.stringify({
                  id: root,
                  channel_id: channel,
                  root_id: "",
                }),
              },
            }),
          ),
        ]),
      );
      return true;
    },
    verify() {
      const gate = ["GET /config/client", "GET /users/me/preferences"];
      const list = [...gate, `GET /users/me/teams/${team}/drafts`];
      const policyEnd = list.length + 2;
      assert.deepEqual(requests.slice(0, list.length), list);
      assert.deepEqual(requests.slice(list.length, policyEnd).sort(), [
        "GET /config/client",
        "GET /license/client",
      ]);
      assert.deepEqual(requests.slice(policyEnd), [
        ...gate,
        "POST /drafts",
        ...gate,
        `DELETE /users/me/channels/${channel}/drafts/${root}`,
        ...list,
        ...list,
        ...list,
      ]);
      assert.equal(sockets, 1);
      console.log(
        "Signed WebView drafts verified the active socket ID, cancellation, retirement, and zero draft requests during local edits.",
      );
    },
  };
}
