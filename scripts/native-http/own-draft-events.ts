import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { eventTextFrame, upgradeEventSocket } from "./event-socket.ts";

const ownerPrefix = "/draft-event-window/api/v4";
const peerPrefix = "/draft-event-peer/api/v4";

function route(path: string) {
  if (path.startsWith(`${ownerPrefix}/`)) return "owner";
  if (path.startsWith(`${peerPrefix}/`)) return "peer";
  return null;
}
const channel = "c".repeat(26);
const root = "r".repeat(26);
const team = "t".repeat(26);
const initialQueue = "a".repeat(26);
const replacement = "b".repeat(26);
const peerQueue = "d".repeat(26);

function frame(
  seq: number,
  event: string,
  data: object,
  broadcast: object = {},
) {
  return eventTextFrame(JSON.stringify({ seq, event, data, broadcast }));
}

function post(seq: number) {
  return frame(
    seq,
    "posted",
    {
      post: JSON.stringify({
        id: String(seq).padStart(26, "0"),
        channel_id: channel,
        root_id: "",
      }),
    },
    { channel_id: channel },
  );
}

function draft(seq: number, event: string, user: string, address: string) {
  return frame(
    seq,
    event,
    {
      draft: JSON.stringify({
        user_id: user,
        channel_id: channel,
        root_id: address,
        message: "private draft content",
        update_at: 90,
        delete_at: 0,
        file_ids: ["f".repeat(26)],
      }),
    },
    { user_id: user, channel_id: channel },
  );
}

export function ownDraftEventsFixture(owner: string, peer: string) {
  const upgrades: string[] = [];
  const requests: string[] = [];
  function signed(req: IncomingMessage) {
    assert.equal(req.headers.cookie, undefined);
    const token = req.headers.authorization;
    assert.ok(
      token === "Bearer fixture-draft-event-owner" ||
        token === "Bearer fixture-draft-event-peer",
    );
    return token.slice("Bearer fixture-draft-event-".length);
  }

  return {
    handle(req: IncomingMessage, res: ServerResponse, url: URL) {
      const identity = route(url.pathname);
      if (identity === null) return false;
      assert.equal(signed(req), identity);
      assert.equal(req.method, "GET");
      const path = url.pathname.slice(
        (identity === "owner" ? ownerPrefix : peerPrefix).length,
      );
      assert.ok(path === "/config/client" || path === "/license/client");
      assert.equal(url.search, "?format=old");
      requests.push(`${identity} ${path}`);
      const result =
        path === "/config/client"
          ? { WebsocketURL: "" }
          : { IsLicensed: "false" };
      res
        .writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify(result));
      return true;
    },
    upgrade(req: IncomingMessage, socket: Duplex) {
      const url = new URL(req.url ?? "/", "https://localhost");
      const identity = route(url.pathname);
      if (identity === null) return false;
      assert.equal(signed(req), identity);
      assert.equal(
        url.pathname,
        `${identity === "owner" ? ownerPrefix : peerPrefix}/websocket`,
      );
      const address = `${identity} ${url.search}`;
      const expected = [
        "owner ?connection_id=&sequence_number=0",
        `owner ?connection_id=${initialQueue}&sequence_number=1`,
        `owner ?connection_id=${initialQueue}&sequence_number=7`,
        "peer ?connection_id=&sequence_number=0",
        `peer ?connection_id=${peerQueue}&sequence_number=4`,
      ];
      assert.equal(address, expected[upgrades.length]);
      upgrades.push(address);
      upgradeEventSocket(req, socket);
      switch (upgrades.length) {
        case 1:
          socket.write(
            Buffer.concat([
              frame(0, "hello", { connection_id: initialQueue }),
              draft(1, "draft_created", owner, ""),
            ]),
          );
          break;
        case 2:
          socket.end(
            Buffer.concat([
              draft(1, "draft_created", owner, ""),
              post(2),
              frame(
                3,
                "user_added",
                { user_id: owner, team_id: team },
                { channel_id: channel },
              ),
              draft(4, "draft_deleted", owner, root),
              draft(5, "draft_created", peer, "malformed private root"),
              post(6),
              Buffer.from([0x88, 2, 0x03, 0xe8]),
            ]),
          );
          break;
        case 3:
          socket.write(
            Buffer.concat([
              frame(0, "hello", { connection_id: replacement }),
              post(1),
            ]),
          );
          break;
        case 4:
          socket.write(
            Buffer.concat([
              frame(0, "hello", { connection_id: peerQueue }),
              draft(1, "draft_created", owner, ""),
              draft(
                2,
                "draft_deleted",
                owner,
                "another private malformed root",
              ),
              draft(3, "draft_updated", peer, root),
              draft(4, "draft_deleted", peer, "invalid own root"),
              post(5),
            ]),
          );
          break;
        case 5:
          socket.write(
            Buffer.concat([draft(4, "draft_deleted", peer, root), post(5)]),
          );
          break;
      }
      return true;
    },
    verify() {
      assert.equal(upgrades.length, 5);
      assert.deepEqual(requests.sort(), [
        "owner /config/client",
        "owner /license/client",
        "peer /config/client",
        "peer /license/client",
      ]);
      console.log(
        "Signed draft event window verified ordered delivery, ACK/replay, replacement, malformed addresses and account isolation.",
      );
    },
  };
}
