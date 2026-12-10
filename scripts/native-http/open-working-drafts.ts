import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { arrayBuffer, json } from "node:stream/consumers";
import { eventTextFrame, upgradeEventSocket } from "./event-socket.ts";

const prefix = "/draft-observation/api/v4/";
const team = "t".repeat(26);
const otherTeam = "e".repeat(26);
const direct = "d".repeat(26);
const group = "g".repeat(26);
const channel = "c".repeat(26);
const fileChannel = "f".repeat(26);
const root = "r".repeat(26);
const peer = "b".repeat(26);
const category = "z".repeat(26);
const marker = "m".repeat(26);
const created = "a".repeat(26);
const earlier = 1_700_000_000_000;

export function openWorkingDraftsFixture(
  owner: string,
  back: () => Promise<void>,
) {
  let socket: Duplex | undefined;
  let upgrades = 0;
  let sequence = 0;
  let reads = 0;
  let configReads = 0;
  let queued = 0;
  let sync = true;
  let access = true;
  let remote: object | undefined;
  let heldDraft: (() => void) | undefined;
  let heldPost: (() => void) | undefined;
  let retained = false;
  let personalDrafts = false;
  let retainedPosts = 0;
  let retainedUploads = 0;
  let retainedReads = 0;
  let heldReturn: (() => void) | undefined;
  const ready = "j".repeat(26);
  const unknown = "k".repeat(26);
  const device = "i".repeat(26);
  const prior = "o".repeat(26);
  const turn = new EventTarget();

  function post(id: string, message: string, time: number) {
    return {
      id,
      user_id: owner,
      channel_id: channel,
      root_id: "",
      message,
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
    };
  }
  const posts = [post(root, "Release rehearsal discussion", earlier)];
  function emit(event: string, data: object, broadcast: object = {}) {
    assert(socket);
    socket.write(
      eventTextFrame(
        JSON.stringify({ seq: sequence++, event, data, broadcast }),
      ),
    );
  }
  function draft(message: string, update: number) {
    return {
      user_id: owner,
      channel_id: channel,
      root_id: "",
      message,
      create_at: earlier,
      update_at: earlier + update,
      delete_at: 0,
    };
  }
  function notice(action: "updated" | "deleted", row: object) {
    emit(
      `draft_${action}`,
      { draft: JSON.stringify(row) },
      { user_id: owner, channel_id: channel },
    );
  }
  function signed(req: IncomingMessage) {
    assert.equal(req.headers.authorization, "Bearer draft-observation");
    assert.equal(req.headers.cookie, undefined);
  }
  async function until(check: () => boolean) {
    if (check()) return;
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(
        () =>
          finish(
            new Error(
              `Expected draft fixture step (upgrades=${upgrades}, draft GETs=${reads}, config GETs=${configReads}, retained GETs=${retainedReads}, posts=${retainedPosts})`,
            ),
          ),
        6000,
      );
      function change() {
        if (check()) finish();
      }
      function finish(error?: Error) {
        turn.removeEventListener("change", change);
        clearTimeout(timeout);
        if (error) reject(error);
        else resolve();
      }
      turn.addEventListener("change", change);
    });
  }
  return {
    async handle(req: IncomingMessage, res: ServerResponse, url: URL) {
      if (!url.pathname.startsWith(prefix)) return false;
      signed(req);
      const path = url.pathname.slice(prefix.length);
      function respond(value: unknown, status = 200) {
        res
          .writeHead(status, { "content-type": "application/json" })
          .end(JSON.stringify(value));
        return true;
      }
      function rows() {
        return respond(remote ? [remote] : null);
      }
      if (path === `users/me/teams/${team}/drafts`) {
        assert.equal(req.method, "GET");
        if (personalDrafts) return respond([]);
        if (retained) {
          retainedReads++;
          assert(
            retainedReads <= 3,
            "Unexpected draft read during editor navigation",
          );
          const reply = () =>
            respond([
              {
                ...draft("", 100),
                channel_id: fileChannel,
                file_ids: [ready],
                metadata: {
                  files: [{ id: ready, name: "итоги.xlsx", size: 348160 }],
                },
              },
              {
                ...draft("Готовлю итоговый отчёт", 100),
                root_id: root,
                file_ids: [ready, unknown],
                metadata: {
                  files: [{ id: ready, name: "итоги.xlsx", size: 348160 }],
                },
              },
            ]);
          if (retainedReads !== 2) {
            turn.dispatchEvent(new Event("change"));
            return reply();
          }
          heldReturn = reply;
          turn.dispatchEvent(new Event("change"));
          return true;
        }
        assert(!heldDraft, "Overlapping signed draft requests");
        assert(++reads <= 7, "Unexpected repeated draft request");
        if (!access)
          return respond(
            { status_code: 403, id: "api.context.permissions.app_error" },
            403,
          );
        if (reads === 2) {
          const stale = draft("Intermediate device edit", 2);
          heldDraft = () => respond([stale]);
          turn.dispatchEvent(new Event("change"));
          return true;
        }
        return rows();
      }
      if (path === "config/client") {
        configReads++;
        turn.dispatchEvent(new Event("change"));
        return respond({
          AllowSyncedDrafts: String(sync),
          CollapsedThreads: "always_on",
          EnableUserStatuses: "false",
          EnableFileAttachments: "true",
          EnableMobileFileUpload: "true",
          MaxFileSize: "10485760",
          WebsocketURL: "",
        });
      }
      if (path === "license/client") return respond({ IsLicensed: "false" });
      if (path === "users/me/teams")
        return respond([
          { id: team, name: "north", display_name: "North", delete_at: 0 },
          { id: otherTeam, name: "south", display_name: "South", delete_at: 0 },
        ]);
      if (path === "users/me/teams/members")
        return respond([
          { team_id: team, user_id: owner, roles: "team_user", delete_at: 0 },
          {
            team_id: otherTeam,
            user_id: owner,
            roles: "team_user",
            delete_at: 0,
          },
        ]);
      if (path === "users/me" || path === `users/${owner}`)
        return respond({ id: owner, username: "reader", roles: "system_user" });
      if (path === "users/ids") {
        const ids = await json(req);
        assert(Array.isArray(ids));
        return respond(
          ids.map((id) => ({
            id,
            username: id === peer ? "aurora" : "reader",
          })),
        );
      }
      if (path === "roles/names") {
        const roles = await json(req);
        assert(Array.isArray(roles));
        return respond(
          roles.map((name) => ({
            name,
            permissions: ["create_post", "upload_file"],
          })),
        );
      }
      const otherRoute = `users/me/teams/${otherTeam}`;
      if (path === `${otherRoute}/channels`)
        return respond([
          {
            id: direct,
            team_id: "",
            type: "D",
            name: [owner, peer].sort().join("__"),
            display_name: "",
            delete_at: 0,
          },
          {
            id: group,
            team_id: "",
            type: "G",
            name: "group",
            display_name: "reader, aurora",
            delete_at: 0,
          },
        ]);
      if (path === `${otherRoute}/channels/members`)
        return respond(
          [direct, group].map((channel_id) => ({
            channel_id,
            user_id: owner,
            roles: "channel_user",
          })),
        );
      if (path === `${otherRoute}/channels/categories`)
        return respond({ order: [], categories: [] });
      if (path === "users/usernames") {
        const names = await json(req);
        assert(Array.isArray(names));
        return respond(
          names.map((username) => ({
            id: username === "aurora" ? peer : owner,
            username,
          })),
        );
      }
      const teamRoute = `users/me/teams/${team}`;
      if (path === `${teamRoute}/channels`)
        return respond(
          [channel, fileChannel].map((id) => ({
            id,
            team_id: team,
            name: id === channel ? "town-square" : "files",
            display_name: id === channel ? "Town Square" : "Files",
            type: "O",
            delete_at: 0,
          })),
        );
      if (path === `${teamRoute}/channels/members`)
        return respond(
          [channel, fileChannel].map((channel_id) => ({
            channel_id,
            user_id: owner,
            roles: "channel_user",
          })),
        );
      if (path === `${teamRoute}/channels/categories`)
        return respond({
          order: [category],
          categories: [
            {
              id: category,
              team_id: team,
              user_id: owner,
              type: "channels",
              display_name: "Channels",
              channel_ids: [channel, fileChannel],
              sorting: "alpha",
              sort_order: 0,
              muted: false,
              collapsed: false,
            },
          ],
        });
      if (path === `${teamRoute}/threads` || path === `${otherRoute}/threads`)
        return respond({ total: 0, threads: [] });
      if (
        path === "users/me/preferences" ||
        path === `${teamRoute}/unread` ||
        path === `teams/${team}/commands/autocomplete` ||
        path === "channels/members/me/view" ||
        path.endsWith("/bookmarks")
      )
        return respond([]);
      if (
        path === `channels/${channel}/posts` ||
        path === `channels/${fileChannel}/posts` ||
        path === `channels/${direct}/posts` ||
        path === `channels/${group}/posts` ||
        path === `posts/${root}/thread`
      ) {
        const thread = path === `posts/${root}/thread`;
        const rows = thread
          ? posts.filter((post) => post.id === root || post.root_id === root)
          : path === `channels/${channel}/posts`
            ? posts
            : [];
        return respond({
          posts: Object.fromEntries(rows.map((row) => [row.id, row])),
          order: rows.map(({ id }) => id).reverse(),
          ...(thread && { has_next: false }),
          next_post_id: "",
          prev_post_id: "",
          first_inaccessible_post_time: 0,
        });
      }
      if (path === `posts/${root}` || path === `posts/${marker}`) {
        return respond(posts.find((row) => row.id === path.slice(6)));
      }
      if (path === "files" && retained) {
        assert.equal(req.method, "POST");
        const form = await new Response(await arrayBuffer(req), {
          headers: { "Content-Type": req.headers["content-type"] ?? "" },
        }).formData();
        const file = form.get("files");
        assert(file instanceof File);
        assert.equal(form.get("channel_id"), channel);
        assert.equal(file.name, "bridge-fast.txt");
        assert.equal(await file.text(), "bridge-fast");
        assert.equal(++retainedUploads, 1);
        return respond(
          {
            client_ids: [form.get("client_ids")],
            file_infos: [
              {
                id: device,
                user_id: owner,
                channel_id: channel,
                name: file.name,
                size: file.size,
              },
            ],
          },
          201,
        );
      }
      if (path === "files")
        return respond(
          {
            file_infos: [
              {
                id: "i".repeat(26),
                user_id: owner,
                channel_id: fileChannel,
                name: "bridge-fast.txt",
                size: 15,
              },
            ],
          },
          201,
        );
      if (path === "posts" && req.method === "POST") {
        const body = (await json(req)) as {
          message: string;
          pending_post_id: string;
        };
        if (retained) {
          const first = ++retainedPosts === 1;
          assert(retainedPosts <= 2);
          assert.match(
            body.pending_post_id,
            new RegExp(`^${owner}:[0-9a-f-]{36}$`, "u"),
          );
          const expected = first
            ? { channel_id: fileChannel, message: "", file_ids: [ready] }
            : {
                channel_id: channel,
                root_id: root,
                message: "Готовлю итоговый отчёт",
                file_ids: [unknown, prior, device],
              };
          assert.deepEqual(body, {
            ...expected,
            pending_post_id: body.pending_post_id,
          });
          const sent = {
            ...post(
              first ? "p".repeat(26) : "q".repeat(26),
              body.message,
              earlier + 60 + retainedPosts,
            ),
            ...expected,
            root_id: first ? "" : root,
            pending_post_id: body.pending_post_id,
          };
          if (!first) {
            turn.dispatchEvent(new Event("change"));
            return respond(sent, 201);
          }
          heldPost = () => respond(sent, 201);
          turn.dispatchEvent(new Event("change"));
          return true;
        }
        assert.equal(body.message, "Local channel draft");
        queued++;
        heldPost = () =>
          respond(
            {
              ...post(created, body.message, earlier + 50),
              pending_post_id: body.pending_post_id,
            },
            201,
          );
        turn.dispatchEvent(new Event("change"));
        return true;
      }
      return respond(
        { status_code: 404, id: "fixture.optional-draft-route" },
        404,
      );
    },
    upgrade(req: IncomingMessage, connection: Duplex) {
      if (
        new URL(req.url ?? "/", "https://localhost").pathname !==
        `${prefix}websocket`
      )
        return false;
      signed(req);
      assert(!socket);
      upgrades++;
      socket = connection;
      connection.once("close", () => {
        socket = undefined;
      });
      upgradeEventSocket(req, connection);
      emit("hello", { connection_id: "v".repeat(26) });
      turn.dispatchEvent(new Event("change"));
      return true;
    },
    async control(step: string | null) {
      if (!step?.startsWith("working-drafts-")) return false;
      switch (step.slice("working-drafts-".length)) {
        case "local":
          await until(() => configReads >= 3);
          assert.equal(reads, 1);
          assert.equal(
            configReads,
            3,
            "Workspace policy, the first signed socket refresh and managed categories read config at initial entry",
          );
          break;
        case "saved":
          await until(() => Boolean(socket));
          remote = draft("Intermediate device edit", 2);
          notice("updated", remote);
          await until(() => Boolean(heldDraft));
          break;
        case "burst":
          remote = draft("Latest device edit", 3);
          notice("updated", remote);
          notice("updated", remote);
          posts.push(
            post(marker, "A live message during draft refresh", earlier + 20),
          );
          emit(
            "posted",
            { post: JSON.stringify(posts[1]) },
            { channel_id: channel },
          );
          assert.equal(reads, 2);
          break;
        case "release": {
          assert(heldDraft);
          const release = heldDraft;
          heldDraft = undefined;
          release();
          break;
        }
        case "deleted":
          assert(remote);
          notice("deleted", remote);
          remote = undefined;
          break;
        case "silent":
          remote = {
            ...draft("Notice missed until reopen", 4),
            root_id: root,
            file_ids: [prior],
            metadata: {
              files: [{ id: prior, name: "проверка.pdf", size: 1258291 }],
            },
          };
          break;
        case "team-denied":
          access = false;
          break;
        case "team-allowed":
          access = true;
          break;
        case "queued":
          await until(() => Boolean(heldPost));
          assert.equal(reads, 4);
          break;
        case "finish":
          assert(heldPost);
          heldPost();
          break;
        case "disabled":
          sync = false;
          break;
        case "verify":
          assert.equal(upgrades, 1);
          assert.equal(reads, 7);
          assert.equal(queued, 1);
          console.log(
            "Open working drafts verified one socket, 7 draft GETs, one queued post, and team access recovery.",
          );
          break;
        case "retained-start":
          assert.equal(reads, 7);
          retained = true;
          sync = true;
          heldPost = undefined;
          break;
        case "retained-back":
          await back();
          break;
        case "retained-prepared":
          await until(() => Boolean(heldReturn));
          assert.equal(retainedReads, 2);
          heldReturn?.();
          heldReturn = undefined;
          assert.equal(retainedPosts, 0);
          assert.equal(retainedUploads, 0);
          console.log(
            "Working draft navigation restored focus with the return GET held, without publication or upload before opening the prepared composers.",
          );
          break;
        case "retained-first":
          await until(() => Boolean(heldPost));
          assert.equal(retainedPosts, 1);
          assert.equal(retainedUploads, 0);
          break;
        case "retained-reply":
          // Returning to drafts starts a background GET. The reply can reach us first.
          await until(() => retainedPosts === 2 && retainedReads === 3);
          assert.equal(retainedUploads, 1);
          console.log(
            "Retained draft composers sent exact channel/reply JSON with the earlier retained ID; only one newly selected file uploaded.",
          );
          break;
        case "personal-start":
          assert.equal(retainedReads, 3);
          personalDrafts = true;
          break;
        case "personal-complete":
          assert.equal(retainedPosts, 2);
          assert.equal(retainedUploads, 1);
          console.log(
            "Opened D/G drafts from a second signed team catalog with no navigation or preference write.",
          );
          break;
        default:
          throw Error(`Unknown working draft fixture step: ${step}`);
      }
      console.log("Open working drafts:", step, {
        reads,
        upgrades,
        queued,
        configReads,
      });
      return true;
    },
  };
}
