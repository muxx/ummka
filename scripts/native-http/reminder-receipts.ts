import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { reminderReceiptScenario as fixture } from "../webview-check/reminder-receipt-data.ts";
import { eventTextFrame, upgradeEventSocket } from "./event-socket.ts";

const ownerQueue = "a".repeat(26);
const peerQueue = "b".repeat(26);

function frame(
  seq: number,
  event: string,
  data: object,
  broadcast: object = {},
) {
  return eventTextFrame(JSON.stringify({ seq, event, data, broadcast }));
}

function receipt(
  seq: number,
  user: string,
  id: string,
  postId: string,
  rootId: string,
  teamName: string,
  extra: {
    recipient?: string;
    channel?: string;
    author?: string;
    props?: object;
  } = {},
) {
  return frame(
    seq,
    "ephemeral_message",
    {
      post: JSON.stringify({
        id,
        user_id: extra.author ?? user,
        channel_id: fixture.channel,
        root_id: rootId,
        type: "system_ephemeral",
        message: "Raw confirmation text stays in the signed stream",
        props: {
          type: "reminder",
          post_id: postId,
          team_name: teamName,
          target_time: fixture.deadline,
          ...(teamName === "" && { username: "sender.one" }),
          ...extra.props,
        },
      }),
    },
    {
      user_id: extra.recipient ?? user,
      channel_id: extra.channel ?? fixture.channel,
      team_id: "",
    },
  );
}

function marker(seq: number) {
  return frame(
    seq,
    "posted",
    {
      post: JSON.stringify({
        id: fixture.cutoff,
        channel_id: fixture.channel,
        root_id: "",
      }),
    },
    { channel_id: fixture.channel },
  );
}

export function reminderReceiptsFixture(owner: string) {
  const upgrades: string[] = [];
  const requests: string[] = [];

  function address(req: IncomingMessage, url: URL) {
    const identity = url.pathname.startsWith(`${fixture.ownerPath}/api/v4/`)
      ? "owner"
      : url.pathname.startsWith(`${fixture.peerPath}/api/v4/`)
        ? "peer"
        : null;
    if (!identity) return null;
    assert.equal(
      req.headers.authorization,
      `Bearer fixture-reminder-receipt-${identity}`,
    );
    assert.equal(req.headers.cookie, undefined);
    const prefix = identity === "owner" ? fixture.ownerPath : fixture.peerPath;
    return {
      identity,
      operation: url.pathname.slice(prefix.length + "/api/v4/".length),
    };
  }

  return {
    handle(req: IncomingMessage, res: ServerResponse, url: URL) {
      const signed = address(req, url);
      if (!signed) return false;
      assert.equal(
        req.method,
        "GET",
        "Receiving an ephemeral reminder must not write to Mattermost",
      );
      const { identity, operation } = signed;
      requests.push(`${identity} ${operation}`);
      let body: object;
      if (operation === "config/client") body = { WebsocketURL: "" };
      else if (operation === "license/client") body = { IsLicensed: "false" };
      else {
        assert.equal(identity, "owner");
        assert.equal(operation, `channels/${fixture.channel}/posts`);
        const row = (id: string, rootId: string, createAt: number) => ({
          id,
          channel_id: fixture.channel,
          root_id: rootId,
          user_id: owner,
          message: "Ordinary history",
          type: "",
          hashtags: "",
          is_pinned: false,
          create_at: createAt,
          update_at: createAt,
          edit_at: 0,
          delete_at: 0,
          reply_count: 0,
          last_reply_at: 0,
          participants: [],
        });
        body = {
          posts: {
            [fixture.root]: row(fixture.root, "", 2000),
            [fixture.reply]: row(fixture.reply, fixture.root, 3000),
          },
          order: [fixture.reply, fixture.root],
          prev_post_id: "",
          next_post_id: "",
        };
      }
      res
        .writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify(body));
      return true;
    },
    upgrade(req: IncomingMessage, socket: Duplex) {
      const url = new URL(req.url ?? "/", "https://localhost");
      const signed = address(req, url);
      if (!signed) return false;
      assert.equal(signed.operation, "websocket");
      const visit = `${signed.identity} ${url.search}`;
      const expected = [
        "owner ?connection_id=&sequence_number=0",
        `owner ?connection_id=${ownerQueue}&sequence_number=1`,
        "peer ?connection_id=&sequence_number=0",
      ];
      assert.equal(visit, expected[upgrades.length]);
      upgrades.push(visit);
      upgradeEventSocket(req, socket);
      const earlyReply = (seq: number) =>
        receipt(seq, owner, fixture.first, fixture.reply, fixture.reply, "");
      switch (upgrades.length) {
        case 1:
          socket.write(
            Buffer.concat([
              frame(0, "hello", { connection_id: ownerQueue }),
              earlyReply(1),
            ]),
          );
          break;
        case 2:
          socket.write(
            Buffer.concat([
              earlyReply(1),
              earlyReply(2),
              receipt(
                3,
                owner,
                fixture.second,
                fixture.reply,
                fixture.root,
                "",
              ),
              receipt(
                4,
                owner,
                fixture.team,
                fixture.root,
                fixture.root,
                "gold__team",
              ),
              receipt(5, owner, "w".repeat(26), fixture.root, "", "", {
                recipient: fixture.peer,
              }),
              receipt(6, owner, "x".repeat(26), fixture.root, "", "", {
                author: fixture.peer,
              }),
              receipt(7, owner, "y".repeat(26), fixture.root, "", "", {
                channel: fixture.root,
              }),
              receipt(8, owner, "z".repeat(26), "invalid", "", ""),
              receipt(9, owner, "2".repeat(26), fixture.root, "", "", {
                props: { target_time: 1.5 },
              }),
              receipt(10, owner, "3".repeat(26), fixture.root, "", "", {
                props: { type: "slash_command" },
              }),
              marker(11),
              receipt(12, owner, fixture.retiring, fixture.root, "", ""),
            ]),
          );
          break;
        case 3:
          socket.write(
            Buffer.concat([
              frame(0, "hello", { connection_id: peerQueue }),
              receipt(1, owner, fixture.retiring, fixture.root, "", ""),
              receipt(
                2,
                fixture.peer,
                fixture.first,
                fixture.root,
                fixture.root,
                "gold__team",
              ),
              marker(3),
            ]),
          );
          break;
      }
      return true;
    },
    verify() {
      assert.equal(upgrades.length, 3);
      assert.deepEqual(requests.sort(), [
        `owner channels/${fixture.channel}/posts`,
        "owner config/client",
        "owner license/client",
        "peer config/client",
        "peer license/client",
      ]);
      console.log(
        "Signed reminder receipts verified their owner, both reply forms, delivery ID, replay, retirement and zero writes.",
      );
    },
  };
}
