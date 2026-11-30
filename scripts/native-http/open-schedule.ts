import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { json as readJson } from "node:stream/consumers";
import { eventTextFrame, upgradeEventSocket } from "./event-socket.ts";

const ownerPath = "/schedule-observation/api/v4/";
const peerPath = "/schedule-observation-peer/api/v4/";
const primary = "t".repeat(26);
const secondary = "u".repeat(26);
const peerUser = "b".repeat(26);
const absentChannel = "k".repeat(26);
const directChannel = "d".repeat(26);
const appointment = "s".repeat(26);
const direct = "j".repeat(26);
const other = "m".repeat(26);
const peerPost = "p".repeat(26);
const channelFor = (team: string) => (team === primary ? "c" : "g").repeat(26);

function send(res: ServerResponse, result: unknown, status = 200) {
  res
    .writeHead(status, { "content-type": "application/json" })
    .end(JSON.stringify(result));
  return true;
}

async function until(check: () => boolean, label: string) {
  const deadline = Date.now() + 7000;
  while (!check()) {
    assert(Date.now() < deadline, label);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

export function openScheduleFixture(owner: string) {
  const requests: string[] = [];
  const aborted: string[] = [];
  const policyReads = new Set<string>();
  let socket: Duplex | undefined;
  let peerSocket: Duplex | undefined;
  let seq = 0;
  let renew = false;
  let upgrades = 0;
  let peerUpgrades = 0;
  let confirmed = false;
  let channelReads = 0;
  let enabled = true;
  let pending: { label: string; release: () => void } | undefined;
  const live = new Map();
  function row(id: string, channel: string, time: number, title: string) {
    return {
      id,
      channel_id: channel,
      user_id: owner,
      root_id: "",
      message: title,
      create_at: 1400,
      update_at: 1450,
      delete_at: 0,
      scheduled_at: time,
      processed_at: 0,
      error_code: "",
    };
  }
  const moved = row(appointment, absentChannel, 5400, "North rehearsal");
  const dg = row(direct, directChannel, 4800, "Shared rehearsal");
  const south = row(other, absentChannel, 6300, "South rehearsal");
  const phases = [
    {
      label: "cold",
      team: primary,
      teamRows: [{ ...moved, scheduled_at: 4200 }],
      directRows: [dg],
      hold: true,
    },
    { label: "moved", team: primary, teamRows: [moved], directRows: [dg] },
    {
      label: "warm",
      team: primary,
      teamRows: [],
      directRows: [],
      hold: true,
      fail: true,
    },
    { label: "deleted", team: primary, teamRows: [], directRows: [] },
    { label: "reconciled", team: primary, teamRows: [moved], directRows: [dg] },
    {
      label: "switch-team",
      team: primary,
      teamRows: [{ ...moved, scheduled_at: 7900 }],
      directRows: [],
      hold: true,
    },
    {
      label: "south",
      team: secondary,
      teamRows: [south],
      directRows: [dg],
      hold: true,
    },
    {
      label: "disabled",
      team: secondary,
      teamRows: [south],
      directRows: [dg],
      hold: true,
    },
    {
      label: "switch-account",
      team: secondary,
      teamRows: [south],
      directRows: [dg],
      hold: true,
    },
    {
      label: "peer",
      team: primary,
      teamRows: [
        {
          ...row(peerPost, absentChannel, 3300, "Peer rehearsal"),
          user_id: peerUser,
        },
      ],
      directRows: [],
    },
  ];
  function write(
    target: Duplex,
    sequence: number,
    event: string,
    data: object,
    broadcast: object = {},
  ) {
    target.write(
      eventTextFrame(JSON.stringify({ seq: sequence, event, data, broadcast })),
    );
  }
  function schedule(kind: string, post = moved) {
    assert(socket);
    write(
      socket,
      ++seq,
      `scheduled_post_${kind}`,
      { scheduledPost: JSON.stringify(post) },
      {
        user_id: owner,
        channel_id: "",
        team_id: "",
      },
    );
  }
  function post(marker: string) {
    assert(socket);
    const id = (live.size === 0 ? "a" : "z").repeat(26);
    const time = 1_700_000_000_000 + seq;
    const published = {
      id,
      channel_id: channelFor(primary),
      user_id: peerUser,
      root_id: "",
      type: "",
      hashtags: "",
      is_pinned: false,
      create_at: time,
      update_at: time,
      edit_at: 0,
      delete_at: 0,
      reply_count: 0,
      last_reply_at: 0,
      participants: [],
      message: marker,
    };
    live.set(id, published);
    write(
      socket,
      ++seq,
      "posted",
      { post: JSON.stringify(published) },
      { channel_id: published.channel_id },
    );
  }
  function verifySigned(req: IncomingMessage, peer: boolean) {
    assert.equal(
      req.headers.authorization,
      `Bearer schedule-observation${peer ? "-peer" : ""}`,
    );
    assert.equal(req.headers.cookie, undefined);
  }
  return {
    upgrade(req: IncomingMessage, connection: Duplex) {
      const url = new URL(req.url ?? "/", "https://fixture.test");
      const peer = url.pathname === `${peerPath}websocket`;
      if (!peer && url.pathname !== `${ownerPath}websocket`) return false;
      verifySigned(req, peer);
      upgradeEventSocket(req, connection);
      connection.on("error", (error: NodeJS.ErrnoException) => {
        if (error.code !== "ECONNRESET") throw error;
      });
      if (peer) {
        assert(!peerSocket);
        peerUpgrades++;
        peerSocket = connection;
        connection.once("close", () => {
          if (peerSocket === connection) peerSocket = undefined;
        });
        write(connection, 0, "hello", { connection_id: "p".repeat(26) });
      } else {
        assert(!socket);
        socket = connection;
        connection.once("close", () => {
          if (socket === connection) socket = undefined;
        });
        upgrades++;
        assert.equal(
          url.searchParams.get("connection_id"),
          renew ? "a".repeat(26) : "",
        );
        write(connection, 0, "hello", {
          connection_id: (renew ? "z" : "a").repeat(26),
        });
      }
      return true;
    },

    async handle(req: IncomingMessage, res: ServerResponse, url: URL) {
      const peer = url.pathname.startsWith(peerPath);
      const prefix = peer ? peerPath : ownerPath;
      if (!url.pathname.startsWith(prefix)) return false;
      verifySigned(req, peer);
      const respond = (result: unknown, status?: number) =>
        send(res, result, status);
      const path = url.pathname.slice(prefix.length);
      const user = peer ? peerUser : owner;
      const teams = peer ? [primary] : [primary, secondary];
      if (path.startsWith("posts/scheduled/team/")) {
        const phase = phases[requests.length];
        assert.ok(phase, "Unexpected signed schedule request");
        assert.equal(path, `posts/scheduled/team/${phase.team}`);
        assert.equal(peer, phase.label === "peer");
        assert.equal(req.method, "GET");
        assert.equal(url.search, "?includeDirectChannels=true");
        assert(!pending, `Overlapping ${pending?.label} and ${phase.label}`);
        requests.push(phase.label);
        function release() {
          if (phase.fail)
            send(
              res,
              { status_code: 503, id: "fixture.schedule.failure" },
              503,
            );
          else
            respond({
              [phase.team]: phase.teamRows,
              directChannels: phase.directRows,
            });
        }
        if (phase.hold) {
          pending = { label: phase.label, release };
          res.once("close", () => {
            if (res.writableEnded) return;
            aborted.push(phase.label);
            if (pending?.label === phase.label) pending = undefined;
          });
        } else release();
        return true;
      }
      if (path === "config/client") {
        assert.equal(url.search, "?format=old");
        policyReads.add(peer ? "peer" : String(enabled));
        return respond({
          ScheduledPosts: String(peer || enabled),
          CollapsedThreads: "always_on",
          EnableUserStatuses: "false",
          WebsocketURL: "",
        });
      }
      if (path === "license/client") return respond({ IsLicensed: "true" });
      if (path === "users/me/teams")
        return respond(
          teams.map((id) => ({
            id,
            name: id === primary ? "north" : "south",
            display_name: id === primary ? "North" : "South",
            delete_at: 0,
          })),
        );
      if (path === "users/me/teams/members")
        return respond(
          teams.map((team_id) => ({
            team_id,
            user_id: user,
            roles: "team_user",
            delete_at: 0,
          })),
        );
      if (path === "users/me/preferences") return respond([]);
      if (path === "users/me" || path === `users/${user}`)
        return respond({ id: user, username: "reader", roles: "system_user" });
      if (path === "users/ids") {
        const ids = await readJson(req);
        assert(Array.isArray(ids));
        return respond(
          ids.map((id) => ({ id, username: id === user ? "reader" : "peer" })),
        );
      }
      if (path === "roles/names") {
        const roles = await readJson(req);
        assert(Array.isArray(roles));
        return respond(
          roles.map((name) => ({ name, permissions: ["create_post"] })),
        );
      }
      for (const team of teams) {
        const channel = channelFor(team);
        const teamRoute = `users/me/teams/${team}`;
        if (path === `teams/${team}/commands/autocomplete`) return respond([]);
        if (path === `${teamRoute}/channels`)
          return respond([
            {
              id: channel,
              team_id: team,
              name: "town-square",
              display_name: "Rehearsal",
              type: "O",
              delete_at: 0,
            },
          ]);
        if (path === `${teamRoute}/channels/members`)
          return respond([
            { channel_id: channel, user_id: user, roles: "channel_user" },
          ]);
        if (path === `${teamRoute}/channels/categories`)
          return respond({ order: [], categories: [] });
        if (path === `channels/${channel}/stats`)
          return respond({ channel_id: channel, member_count: 1 });
        if (path === `channels/${channel}/posts`) {
          if (!peer && team === primary) channelReads++;
          const posts =
            !peer && team === primary ? Object.fromEntries(live) : {};
          return respond({
            posts,
            order: Object.keys(posts).reverse(),
            prev_post_id: "",
            next_post_id: "",
            first_inaccessible_post_time: 0,
          });
        }
      }
      const standard = [
        /^users\/me\/teams\/[a-z0-9]+\/unread$/i,
        /^users\/me\/teams\/[a-z0-9]+\/threads$/i,
        /^channels\/members\/me\/view$/,
        /^users\/me\/bookmarks$/,
        /^channels\/[a-z0-9]+\/bookmarks$/i,
      ];
      if (standard.some((pattern) => pattern.test(path))) {
        return respond(path.endsWith("threads") ? { threads: [] } : []);
      }
      console.log("Optional schedule window request:", req.method, path);
      return respond(
        { status_code: 404, id: "fixture.schedule.optional" },
        404,
      );
    },

    async control(step: string | null, detail: string) {
      if (!step?.startsWith("schedule-list-")) return false;
      const action = step.slice("schedule-list-".length);
      console.log(
        "Open schedule gate:",
        action,
        detail,
        JSON.stringify({ channelReads, upgrades, requests }),
      );
      switch (action) {
        case "ready":
          await until(
            () => Boolean(socket) && channelReads > 0,
            "Schedule window did not open its signed socket and timeline",
          );
          assert.deepEqual(requests, []);
          break;
        case "arrived":
          await until(
            () => pending?.label === detail,
            `No held GET for ${detail}`,
          );
          break;
        case "release": {
          assert.equal(pending?.label, detail);
          const reply = pending;
          pending = undefined;
          reply?.release();
          break;
        }
        case "aborted":
          await until(
            () => aborted.includes(detail),
            `GET ${detail} was not cancelled`,
          );
          break;
        case "change":
          schedule("updated");
          schedule("updated");
          post("Published while schedule GET is held.");
          break;
        case "closed-events":
          schedule("updated");
          post("Published while schedule is closed.");
          break;
        case "delete":
          schedule("deleted");
          break;
        case "more":
          schedule("updated");
          break;
        case "count":
          assert.equal(requests.length, Number(detail));
          break;
        case "reconcile": {
          assert.equal(upgrades, 1);
          assert(socket);
          renew = true;
          seq = 0;
          const disconnect = socket;
          socket = undefined;
          disconnect.end(Buffer.from([0x88, 2, 0x03, 0xe8]));
          break;
        }
        case "disable":
          enabled = false;
          break;
        case "enable":
          enabled = true;
          break;
        case "peer-online":
          await until(
            () => Boolean(peerSocket),
            "The replacement account did not subscribe",
          );
          break;
        case "peer-offline":
          await until(
            () => peerUpgrades === 1 && !peerSocket,
            "The offline account kept its subscription",
          );
          assert.equal(requests.length, 10);
          break;
        case "complete":
          await until(
            () => !socket && !peerSocket,
            "Closed schedule window kept a signed WebSocket",
          );
          assert.deepEqual(
            requests,
            phases.map((phase) => phase.label),
          );
          assert.deepEqual(aborted, [
            "switch-team",
            "disabled",
            "switch-account",
          ]);
          assert.deepEqual([...policyReads].sort(), ["false", "peer", "true"]);
          assert.equal(upgrades, 2);
          assert.equal(peerUpgrades, 1);
          confirmed = true;
          console.log(
            "Signed schedule observation verified",
            JSON.stringify({
              requests,
              aborted,
              socketCount: upgrades + peerUpgrades,
            }),
          );
          break;
        default:
          assert.fail(`Unknown schedule fixture gate ${step}`);
      }
      return true;
    },

    verify() {
      assert(confirmed, "The signed schedule window did not finish.");
    },
  };
}
