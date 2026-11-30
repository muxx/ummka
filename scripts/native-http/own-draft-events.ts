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
const scheduledChannel = "k".repeat(26);
const scheduledRoot = "n".repeat(26);
const scheduledReply = "s".repeat(26);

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

function scheduled(
  seq: number,
  event: string,
  user: string,
  id: string,
  rootId: string,
) {
  return frame(
    seq,
    `scheduled_post_${event}`,
    {
      scheduledPost: JSON.stringify({
        id,
        user_id: user,
        channel_id: scheduledChannel,
        root_id: rootId,
        message: "private scheduled content",
        scheduled_at: 1934936300000,
        file_ids: ["f".repeat(26)],
        ...(event === "updated" && { repeat_type: "weekly" }),
      }),
    },
    {
      user_id: user,
      channel_id: "",
      team_id: "",
      omit_connection_id: "o".repeat(26),
    },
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
        `owner ?connection_id=${initialQueue}&sequence_number=11`,
        "peer ?connection_id=&sequence_number=0",
        `peer ?connection_id=${peerQueue}&sequence_number=6`,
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
              scheduled(3, "created", owner, scheduledRoot, ""),
              frame(
                4,
                "user_added",
                { user_id: owner, team_id: team },
                { channel_id: channel },
              ),
              scheduled(5, "updated", owner, scheduledReply, root),
              draft(6, "draft_deleted", owner, root),
              scheduled(7, "deleted", owner, scheduledReply, root),
              draft(8, "draft_created", peer, "malformed private root"),
              scheduled(9, "updated", peer, "private malformed ID", ""),
              post(10),
              Buffer.from([0x88, 2, 0x03, 0xe8]),
            ]),
          );
          break;
        case 3:
          socket.write(
            Buffer.concat([
              frame(0, "hello", { connection_id: replacement }),
              post(1),
              scheduled(2, "updated", owner, scheduledRoot, ""),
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
              scheduled(3, "deleted", owner, "private old ID", root),
              scheduled(4, "updated", peer, scheduledReply, root),
              draft(5, "draft_updated", peer, root),
              draft(6, "draft_deleted", peer, "invalid own root"),
              post(7),
            ]),
          );
          break;
        case 5:
          socket.write(
            Buffer.concat([draft(6, "draft_deleted", peer, root), post(7)]),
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
        "Signed draft and scheduled post events verified ordered delivery, ACK/replay, replacement, malformed addresses and account isolation.",
      );
    },
  };
}
