import assert from "node:assert/strict";
import { type EventEmitter, once } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { arrayBuffer, json } from "node:stream/consumers";
import { eventTextFrame, upgradeEventSocket } from "./event-socket.ts";

export function syncedDraftsFixture(events: EventEmitter, userId: string) {
  const prefix = "/synced-drafts/api/v4";
  const team = "t".repeat(26);
  const other = "b".repeat(26);
  const unloaded = "e".repeat(26);
  const channel = "c".repeat(26);
  const privateChannel = "p".repeat(26);
  const direct = "f".repeat(26);
  const group = "g".repeat(26);
  const file = "i".repeat(26);
  const olderFile = "j".repeat(26);
  const storageRelease = once(events, "release-synced-draft-storage");
  let otherReads = 0;
  const root = "r".repeat(26);
  const socketId = "d".repeat(26);
  let reads = 0;
  let sockets = 0;
  let publications = 0;
  let pendingId: string | undefined;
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
  function fullDraft(
    channelId: string,
    rootId: string,
    message: string,
    updated: number,
  ) {
    return {
      ...draft(message),
      channel_id: channelId,
      root_id: rootId,
      update_at: updated,
      type: "custom_draft_fixture",
      props: { exact: [0, false, null] },
      file_ids: [file],
      metadata: { files: [{ id: file, name: "fixture.txt", size: 37 }] },
      priority: { priority: "important", requested_ack: false },
    };
  }
  function channels(teamId: string) {
    return teamId === team
      ? [
          [channel, "O"],
          [direct, "D"],
        ]
      : teamId === other
        ? [
            [privateChannel, "P"],
            [direct, "D"],
            [group, "G"],
          ]
        : [];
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
      } else if (path === "/users/me/teams") {
        assert.equal(req.method, "GET");
        respond(
          res,
          [team, other, unloaded].map((id, i) => ({
            id,
            name: `stored-draft-team-${i}`,
            display_name: `Stored draft team ${i}`,
            delete_at: 0,
          })),
        );
      } else if (path === "/users/me/teams/members") {
        assert.equal(req.method, "GET");
        respond(
          res,
          [team, other, unloaded].map((team_id) => ({
            team_id,
            user_id: userId,
            delete_at: 0,
          })),
        );
      } else if (path === `/users/me/teams/${other}/drafts`) {
        assert.equal(req.method, "GET");
        if (++otherReads === 1) {
          respond(res, [
            fullDraft(privateChannel, "", "Private B", 303),
            fullDraft(group, "", "Shared group B", 304),
          ]);
        } else {
          assert.equal(otherReads, 2);
          respond(
            res,
            { id: "api.drafts.disabled.app_error", status_code: 501 },
            501,
          );
        }
      } else if (path === `/users/me/teams/${team}/drafts`) {
        assert.equal(req.method, "GET");
        const index = ++reads;
        if (index === 1) respond(res, null);
        else if (index === 4) respond(res, [draft("New connection snapshot")]);
        else if (index === 5) {
          respond(res, [
            fullDraft(channel, "", "Public A", 205),
            fullDraft(channel, root, "Reply A", 204),
            fullDraft(direct, "", "Shared direct A", 203),
            fullDraft(group, "", "Shared group A", 202),
          ]);
        } else if (index === 6) {
          events.emit("synced-draft-storage-race-received");
          await storageRelease;
          respond(res, [
            fullDraft(channel, "", "New public A", 402),
            fullDraft(direct, "", "Stale shared direct", 499),
            fullDraft(group, "", "Stale shared group", 498),
          ]);
        } else if (index === 7) {
          respond(
            res,
            { id: "api.context.permissions.app_error", status_code: 403 },
            403,
          );
        } else if (index === 8) {
          respond(res, [
            fullDraft(channel, "", "New public A", 403),
            fullDraft(channel, root, "Reply A", 204),
            { ...draft(" \t\n\u00a0\uFEFF"), root_id: "y".repeat(26) },
            { ...draft(""), root_id: "x".repeat(26), file_ids: [file] },
            {
              ...draft(""),
              root_id: "w".repeat(26),
              file_ids: [olderFile, file],
              props: { clean: [0, false, null] },
              metadata: {
                files: [{ id: file, name: "fixture.txt", size: 37 }],
              },
            },
            {
              ...draft("Continue signed working draft"),
              channel_id: direct,
              root_id: "",
              file_ids: [olderFile, file],
              props: { exact: [0, false, null] },
              metadata: {
                files: [{ id: file, name: "fixture.txt", size: 37 }],
              },
              priority: {
                priority: "important",
                requested_ack: false,
                persistent_notifications: true,
              },
            },
          ]);
        } else {
          const name = held[index - 2];
          assert.ok(name);
          res.once("close", () => events.emit(`${name}-closed`));
          events.emit(`${name}-received`);
        }
      } else if (
        path.startsWith("/users/me/teams/") &&
        path.includes("/channels")
      ) {
        assert.equal(req.method, "GET");
        const [, , , , teamId, , source] = path.split("/");
        assert.ok([team, other, unloaded].includes(teamId));
        if (source === undefined) {
          assert.equal(url.search, "?include_deleted=true");
          respond(
            res,
            channels(teamId).map(([id, type]) => ({
              id,
              type,
              team_id: type === "O" || type === "P" ? teamId : "",
              name: id,
              display_name: id,
              delete_at: 0,
            })),
          );
        } else if (source === "members") {
          respond(
            res,
            channels(teamId).map(([channel_id]) => ({
              channel_id,
              user_id: userId,
            })),
          );
        } else {
          assert.equal(source, "categories");
          respond(res, { order: [], categories: [] });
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
      } else if (path === "/files") {
        assert.equal(req.method, "POST");
        assert.equal(url.search, "");
        const form = await new Response(await arrayBuffer(req), {
          headers: { "Content-Type": req.headers["content-type"] ?? "" },
        }).formData();
        assert.deepEqual(
          [...form.keys()],
          ["channel_id", "client_ids", "files"],
        );
        assert.equal(form.get("channel_id"), direct);
        const requestId = form.get("client_ids");
        assert(
          typeof requestId === "string" && /^[a-f0-9-]{36}$/u.test(requestId),
        );
        const source = form.get("files");
        assert(source instanceof File);
        assert.equal(source.name, "bridge-fast.txt");
        assert.equal(await source.text(), "bridge-fast");
        respond(
          res,
          {
            client_ids: [requestId],
            file_infos: [
              {
                id: file,
                name: source.name,
                size: source.size,
                channel_id: direct,
                user_id: userId,
              },
            ],
          },
          201,
        );
      } else if (path === "/posts") {
        assert.equal(req.method, "POST");
        assert.equal(url.search, "");
        const body = (await json(req)) as Record<string, unknown>;
        assert.match(
          String(body.pending_post_id),
          new RegExp(`^${userId}:[0-9a-f-]{36}$`, "u"),
        );
        pendingId ??= String(body.pending_post_id);
        assert.deepEqual(body, {
          channel_id: direct,
          message: "Edited signed working draft",
          pending_post_id: pendingId,
          file_ids: [olderFile, file],
          props: { exact: [0, false, null] },
          metadata: {
            priority: {
              priority: "important",
              requested_ack: false,
              persistent_notifications: true,
            },
          },
        });
        if (++publications === 1) {
          res.destroy();
        } else {
          assert.equal(
            publications,
            2,
            "Only the explicit retry may publish again",
          );
          respond(
            res,
            {
              ...body,
              id: "o".repeat(26),
              user_id: userId,
              root_id: "",
              create_at: 1000,
              update_at: 1000,
              delete_at: 0,
            },
            201,
          );
        }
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
      const initialActions = [
        ...gate,
        "POST /drafts",
        ...gate,
        `DELETE /users/me/channels/${channel}/drafts/${root}`,
        ...list,
        ...list,
        ...list,
      ];
      const afterPolicy = requests.slice(policyEnd);
      assert.deepEqual(
        afterPolicy.slice(0, initialActions.length),
        initialActions,
      );
      const storage = afterPolicy.slice(initialActions.length);
      const aList = `GET /users/me/teams/${team}/drafts`;
      const bList = `GET /users/me/teams/${other}/drafts`;
      assert.deepEqual(
        storage.filter((request) => request.endsWith("/drafts")),
        [aList, aList, bList, aList, bList, aList],
      );
      assert.equal(
        storage.filter((request) => request === "GET /config/client").length,
        6,
      );
      assert.equal(
        storage.filter((request) => request === "GET /users/me/preferences")
          .length,
        7,
      );
      assert.deepEqual(storage.slice(-3), [
        "POST /files",
        "POST /posts",
        "POST /posts",
      ]);
      assert.equal(storage.length, 33);
      assert.equal(publications, 2);
      assert.equal(sockets, 1);
      console.log(
        "Signed WebView drafts verified the active socket ID, cancellation, retirement, and zero draft requests during local edits.",
      );
    },
  };
}
