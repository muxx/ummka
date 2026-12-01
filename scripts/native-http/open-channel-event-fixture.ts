import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { json as readJson } from "node:stream/consumers";
import type { AndroidForeground } from "./android-webview.ts";
import { emojiCatalogPng } from "./emoji-catalog-fixture-data.ts";
import { eventTextFrame, upgradeEventSocket } from "./event-socket.ts";

const base = "/team/chat/secondary/api/v4/";
const member = "b".repeat(26),
  peer = "p".repeat(26),
  team = "t".repeat(26),
  channel = "c".repeat(26),
  otherChannel = "j".repeat(26);
const one = "a".repeat(26),
  two = "z".repeat(26),
  reply = "q".repeat(26);
const endpoint = `${base}websocket`;
function emoji(id: string, name: string) {
  return {
    id,
    name,
    creator_id: peer,
    create_at: 1,
    update_at: 1,
    delete_at: 0,
  };
}

const emojiNight = emoji("h".repeat(26), "aurora_night");
const emojiTwo = emoji("i".repeat(26), "aurora2");
const unrelatedEmoji = emoji("o".repeat(26), "irrelevant_aurora");

function row(
  id: string,
  message: string,
  root = "",
  metadata?: { emojis: ReturnType<typeof emoji>[] },
) {
  return {
    id,
    channel_id: channel,
    user_id: peer,
    root_id: root,
    type: "",
    hashtags: "",
    is_pinned: false,
    create_at: 100,
    update_at: 100,
    edit_at: 0,
    delete_at: 0,
    message,
    metadata,
  };
}
export function openChannelEventFixture(foregroundAndroid?: AndroidForeground) {
  const rows = new Map<string, ReturnType<typeof row>>();
  const removedAt = new Map<string, number>();
  let active = false,
    collapsed = true,
    seq = 0,
    reads = 0,
    submitAttempts = 0,
    initialReads = 0;
  let socket: Duplex | undefined;
  const completed: string[] = [];
  const frames: Buffer[] = [];
  let resumed = 0;
  let exactReads = 0;
  let lastMode: boolean | undefined;
  let respond: (() => void) | undefined;
  let awaiting = false;
  let cancelled = false;
  let separateLatest = false;
  let scenario: "crt" | "flat" | "unread" | "emoji" | "background" = "crt";
  let socketConnects: number[] = [];
  let threadMarks = 0;
  let beforeBackgroundMarks = 0;
  let backgroundEditReads = 0;
  const emojiRequests: string[] = [];
  let emojiReady = false;
  const expectedEmojiRequests = [
    "image:aurora2",
    "image:aurora_night",
    "name:missing-aurora",
  ];
  let releaseEmoji: (() => void) | undefined;
  let releaseMissingEmoji: (() => void) | undefined;
  let channelDenied = false;
  let threadReads: { query: string; root: boolean; reply: boolean }[] = [];
  let pendingRootDeletion = false;
  let holdUnreadOwn = false;
  let releaseUnreadOwn: (() => void) | undefined;
  function emit(
    kind: string,
    post: ReturnType<typeof row>,
    audience: { mentions?: unknown } = {},
  ) {
    frames.push(
      eventTextFrame(
        JSON.stringify({
          event: kind,
          seq: ++seq,
          broadcast: { channel_id: channel },
          data: { post: JSON.stringify(post), ...audience },
        }),
      ),
    );
    socket?.write(frames[frames.length - 1]);
  }
  function remove(post: ReturnType<typeof row>) {
    removedAt.set(post.id, post.create_at);
    rows.delete(post.id);
  }
  async function until(check: () => boolean, detail: string) {
    const until = Date.now() + 5000;
    while (!check()) {
      assert(Date.now() < until, detail);
      await new Promise((resolve) => setTimeout(resolve, 8));
    }
  }
  function list(ids: string[]) {
    const objects = Object.fromEntries(
      ids.map((id) => {
        const post = rows.get(id);
        assert(post);
        const replies = [...rows.values()].filter((row) => row.root_id === id);
        return [
          id,
          {
            ...post,
            reply_count: replies.length,
            last_reply_at: replies.length ? 100 : 0,
            participants: [],
          },
        ];
      }),
    );
    return {
      order: ids,
      posts: objects,
      prev_post_id: "",
      next_post_id: "",
      first_inaccessible_post_time: 0,
    };
  }
  return {
    upgrade(req: IncomingMessage, peerSocket: Duplex) {
      const url = new URL(req.url ?? "/", "https://fixture.test");
      const { pathname } = url;
      if (pathname === "/browser-action-check/api/v4/websocket") {
        assert.equal(
          req.headers.authorization,
          "Bearer fixture-browser-action",
        );
        assert.equal(req.headers.cookie, undefined);
        upgradeEventSocket(req, peerSocket);
        peerSocket.write(
          eventTextFrame(
            JSON.stringify({
              event: "hello",
              seq: 0,
              data: { connection_id: "l".repeat(26) },
              broadcast: {},
            }),
          ),
        );
        return true;
      }
      if (pathname !== endpoint) return false;
      assert(active);
      peerSocket.on("error", (error: NodeJS.ErrnoException) => {
        if (error.code !== "ECONNRESET") throw error;
      });
      assert.equal(req.headers.authorization, "Bearer fixture-second-session");
      assert.equal(req.headers.cookie, undefined);
      upgradeEventSocket(req, peerSocket);
      socket = peerSocket;
      peerSocket.once("close", () => {
        if (socket === peerSocket) socket = undefined;
      });
      const queue = "e".repeat(26);
      const from = Number(url.searchParams.get("sequence_number"));
      socketConnects.push(from);
      if (url.searchParams.get("connection_id") === queue) {
        assert(from > 0 && from <= frames.length + 1);
        if (from <= frames.length) resumed++;
        for (const frame of frames.slice(from - 1)) peerSocket.write(frame);
      } else {
        assert.equal(from, 0);
        assert.equal(frames.length, 0);
        peerSocket.write(
          eventTextFrame(
            JSON.stringify({
              event: "hello",
              seq: 0,
              data: { connection_id: queue },
              broadcast: {},
            }),
          ),
        );
      }
      return true;
    },
    async control(step: string | null, detail?: string | null) {
      if (!step?.startsWith("event-window-")) return false;
      const op = step.slice("event-window-".length);
      if (scenario === "flat") console.log("Flat sequence:", op);
      if (scenario === "unread" && op !== "end")
        console.log(`Signed unread fixture: ${op}`);
      if (
        op === "begin" ||
        op === "flat" ||
        op === "unread" ||
        op === "emoji" ||
        op === "background"
      ) {
        active = true;
        collapsed = op !== "flat" && op !== "unread";
        scenario = op === "begin" ? "crt" : op;
        rows.clear();
        removedAt.clear();
        reads = 0;
        submitAttempts = 0;
        initialReads = 0;
        lastMode = undefined;
        seq = 0;
        frames.length = 0;
        resumed = 0;
        exactReads = 0;
        cancelled = false;
        separateLatest = false;
        channelDenied = false;
        threadReads = [];
        pendingRootDeletion = false;
        emojiReady = false;
        socketConnects = [];
        threadMarks = beforeBackgroundMarks = 0;
        backgroundEditReads = 0;
        if (op === "background") {
          const first = row(
            one,
            `Original root seen in the signed window. ${"Baseline paragraph. ".repeat(135)}`,
          );
          rows.set(one, first);
          for (let index = 1; index <= 18; index++) {
            const id = `h${String(index).padStart(25, "0")}`;
            const text = `Saved reply ${index}. ${"Read while in focus. ".repeat(12)}`;
            rows.set(id, {
              ...row(id, text, one),
              create_at: 100 + index,
              update_at: 100 + index,
            });
          }
        }
      } else if (op === "emoji-content") {
        assert.equal(scenario, "emoji");
        assert(
          emojiReady,
          "The signed CRT window must be ready before exposing emoji",
        );
        assert.deepEqual(emojiRequests, []);
        // The account may use the saved flat policy while opening. Publish the
        // fixture posts only after the signed CRT history and observer are ready.
        const first = row(
          one,
          "Северный отчёт :aurora_night: и :wave:. Повтор :aurora_night:.",
          "",
          { emojis: [emojiNight, unrelatedEmoji] },
        );
        const second = row(
          reply,
          "Ответ :aurora_night: и :aurora2:. Неизвестно :missing-aurora:.",
          one,
          { emojis: [emojiNight, emojiTwo] },
        );
        rows.set(first.id, first);
        rows.set(second.id, second);
        emit("posted", first);
      } else if (op === "emoji-release") {
        await until(
          () => Boolean(releaseEmoji),
          "Visible emoji image was never requested by ID",
        );
        releaseEmoji?.();
        releaseEmoji = undefined;
      } else if (op === "emoji-root-rendered") {
        assert.deepEqual(emojiRequests, ["image:aurora_night"]);
      } else if (op === "emoji-first-thread-rendered") {
        await until(
          () => Boolean(releaseMissingEmoji),
          "The first visit never checked the unknown emoji name",
        );
        assert.deepEqual([...emojiRequests].sort(), expectedEmojiRequests);
      } else if (op === "emoji-release-missing") {
        assert(releaseMissingEmoji, "Missing emoji response was not held");
        releaseMissingEmoji();
        releaseMissingEmoji = undefined;
      } else if (op === "reply-diagnostic") {
        assert(detail);
        console.log("Open-channel browser snapshot:", detail);
        console.log(
          "Open-channel fixture snapshot:",
          JSON.stringify({
            scenario,
            seq,
            reads,
            lastMode,
            collapsed,
            channelDenied,
            threadReads,
            socket: Boolean(socket),
            root: rows.has(one),
            reply: rows.has(reply),
          }),
        );
      } else if (op === "ready") {
        const until = Date.now() + 4000;
        while (!socket || reads === 0 || lastMode !== collapsed) {
          assert(
            Date.now() < until,
            "event window did not subscribe and read the empty channel",
          );
          await new Promise((r) => setTimeout(r, 8));
        }
        initialReads = reads;
        if (scenario === "emoji") emojiReady = true;
      } else if (op === "first") {
        const post = row(one, "First event message");
        rows.set(one, post);
        awaiting = true;
        // The authentic REST history still needs refreshing for this address.
        emit("posted", post, { mentions: "malformed" });
      } else if (op === "during") {
        const until = Date.now() + 4000;
        while (!respond) {
          assert(Date.now() < until, "first event did not start HTTP");
          await new Promise((r) => setTimeout(r, 8));
        }
        const post = row(two, "Second event message");
        rows.set(two, post);
        emit("posted", post);
        respond();
        respond = undefined;
      } else if (op === "counts") {
        assert.equal(
          reads - initialReads,
          2,
          "the two groups around an in-flight HTTP read must both reach the server",
        );
      } else if (op === "paused") {
        await until(() => !socket, "The inactive window kept its WebSocket");
      } else if (op === "offline-edit") {
        assert(!socket);
        const post = rows.get(one);
        assert(post);
        post.message = `First event message (${op})`;
        post.update_at++;
        post.edit_at = post.update_at;
        emit("post_edited", post);
      } else if (op === "resumed-edit") {
        await until(
          () => socketConnects.at(-1) === seq && exactReads === 1,
          "A resumed connection did not reapply the edit by exact ID",
        );
      } else if (op === "android-home") {
        assert(foregroundAndroid && socket);
        assert.deepEqual(socketConnects, [0]);
        const held = {
          ...row("v".repeat(26), "Held post before Android Home"),
          create_at: 300,
          update_at: 300,
        };
        rows.set(held.id, held);
        awaiting = true;
        emit("posted", held);
        const checkpoint = seq;
        await until(
          () => Boolean(respond),
          "The signed Android GET was not held",
        );
        try {
          await foregroundAndroid(false);
          await until(
            () => cancelled && !socket,
            "Android Home did not cancel its held GET and socket",
          );
          respond = undefined;
          const next = {
            ...row("u".repeat(26), "Post received after Android Home"),
            create_at: 301,
            update_at: 301,
          };
          rows.set(next.id, next);
          emit("posted", next);
        } finally {
          await foregroundAndroid(true);
        }
        await until(
          () => Boolean(socket),
          "Android did not resume its signed observer",
        );
        assert.deepEqual(socketConnects, [0, checkpoint]);
        console.log(
          `Signed Android Home cancelled the held read and resumed at sequence ${checkpoint}`,
        );
      } else if (op === "background-baseline") {
        assert.deepEqual(socketConnects, [0]);
        assert(threadReads.length > 0);
        beforeBackgroundMarks = threadMarks;
      } else if (op === "background-root" || op === "background-reply") {
        assert.equal(scenario, "background");
        assert(socket, "The minimized workspace retired its signed observer");
        assert.deepEqual(socketConnects, [0]);
        const isRoot = op === "background-root";
        const message = isRoot
          ? "Mention received while minimized"
          : "Reply received while minimized";
        const post = {
          ...row(
            isRoot ? two : reply,
            `${message}. ${"Background message. ".repeat(135)}`,
            isRoot ? "" : one,
          ),
          create_at: isRoot ? 201 : 202,
          update_at: isRoot ? 201 : 202,
        };
        rows.set(post.id, post);
        emit(
          "posted",
          post,
          isRoot ? { mentions: JSON.stringify([member]) } : {},
        );
      } else if (op === "background-hidden-applied") {
        assert(socket);
        assert.deepEqual(socketConnects, [0]);
        assert.equal(threadMarks, beforeBackgroundMarks);
        assert(reads > initialReads && threadReads.some(({ reply }) => reply));
        console.log(
          "Signed hidden root and thread visible in their views before restore",
        );
      } else if (op === "background-checkpoint") {
        await until(
          () => !socket,
          "An offline minimized workspace retained its socket",
        );
        const post = rows.get(two);
        assert(post);
        post.message = post.message.replace(
          "Mention received while minimized",
          "Offline edit received after restoring network",
        );
        post.update_at++;
        post.edit_at = post.update_at;
        emit("post_edited", post);
      } else if (op === "history") {
        assert.equal(rows.size, 0);
        for (let n = 1; n <= 32; n++) {
          const id = `h${n.toString(36).padStart(25, "0")}`;
          const post = row(
            id,
            `History passage ${n}. ${"Older message. ".repeat(24)}`,
          );
          post.create_at = 100 + n;
          post.update_at = post.create_at;
          rows.set(id, post);
          if (n === 32) emit("posted", post);
        }
      } else if (op === "history-edit") {
        const post = rows.get(`h${(15).toString(36).padStart(25, "0")}`);
        assert(post);
        post.message = `Expanded older passage. ${"Remote edit. ".repeat(115)}`;
        post.update_at++;
        post.edit_at = post.update_at;
        emit("post_edited", post);
      } else if (op === "unread-own" || op === "unread-seed-own") {
        const post = {
          ...row("w".repeat(26), "Own published message"),
          user_id: member,
          create_at: 180,
          update_at: 180,
        };
        rows.set(post.id, post);
        if (op === "unread-own") {
          holdUnreadOwn = true;
          emit("posted", post);
          await until(
            () => Boolean(releaseUnreadOwn),
            "Own latest request did not reach the server",
          );
        }
      } else if (op === "unread-replay") {
        const existing = rows.get(`h${(32).toString(36).padStart(25, "0")}`);
        assert(existing);
        emit("posted", existing);
      } else if (
        op === "unread-batch" ||
        op === "unread-deep" ||
        op === "unread-gap"
      ) {
        const group =
          op === "unread-batch"
            ? { prefix: "n", text: "New", at: 200 }
            : op === "unread-deep"
              ? { prefix: "v", text: "Deep", at: 300 }
              : { prefix: "g", text: "Across gap", at: 400 };
        separateLatest = op === "unread-gap";
        for (let n = 1; n <= 3; n++) {
          const post = row(
            `${group.prefix}${String(n).padStart(25, "0")}`,
            `${group.text} published message ${n}`,
          );
          post.create_at = op === "unread-batch" && n < 3 ? 180 : group.at + n;
          post.update_at = post.create_at;
          rows.set(post.id, post);
          if (op !== "unread-batch") emit("posted", post);
        }
        if (op === "unread-batch") {
          assert(
            releaseUnreadOwn,
            "The earlier own history request was not held",
          );
          releaseUnreadOwn();
          releaseUnreadOwn = undefined;
        }
      } else if (op === "unread-first-address") {
        const post = rows.get(`n${"1".padStart(25, "0")}`);
        assert(post);
        emit("posted", post);
      } else if (op === "unread-followup-addresses") {
        // The first address has now been observed, and its latest read returned all three rows.
        for (const n of [2, 3]) {
          const post = rows.get(`n${String(n).padStart(25, "0")}`);
          assert(post);
          emit("posted", post);
        }
      } else if (op === "unread-delete-first") {
        const id = `n${String(1).padStart(25, "0")}`;
        const post = rows.get(id);
        assert(post);
        removedAt.set(id, post.create_at);
        rows.delete(id);
        emit("post_deleted", post);
      } else if (op === "navigate-begin") {
        const post = row(
          "x".repeat(26),
          "There is a delayed post in Live room",
        );
        rows.set(post.id, post);
        awaiting = true;
        emit("posted", post);
        await until(
          () => Boolean(respond),
          "The original channel read never started",
        );
      } else if (op === "navigate-cancelled") {
        await until(
          () => cancelled,
          "Switching channel left the old request open",
        );
        respond = undefined;
      } else if (op === "reply") {
        const post = row(reply, "Live event reply", one);
        rows.set(reply, post);
        emit("posted", post);
      } else if (op === "edit") {
        const post = rows.get(reply);
        assert(post);
        post.message = "Edited event reply";
        post.update_at++;
        emit("post_edited", post);
      } else if (op === "delete-root") {
        const post = rows.get(one);
        assert(post && !pendingRootDeletion);
        // Focus is tested on the signed deletion path. An overlapping exact
        // HTTP 404 would instead retire the editor as unavailable.
        pendingRootDeletion = true;
        emit("post_deleted", post);
      } else if (op === "root-deletion-observed") {
        const post = rows.get(one);
        assert(post && pendingRootDeletion);
        pendingRootDeletion = false;
        remove(post);
        for (const reply of rows.values()) {
          if (reply.root_id === one) remove(reply);
        }
      } else if (op === "delete-reply" || op === "delete-second") {
        const id = op === "delete-reply" ? reply : two;
        const post = rows.get(id);
        assert(post);
        remove(post);
        emit("post_deleted", post);
      } else if (op === "revoke") {
        channelDenied = true;
        emit("posted", row("k".repeat(26), "Now outside the old membership"));
      } else if (op === "complete") {
        assert.equal(pendingRootDeletion, false);
        assert.equal(
          submitAttempts,
          0,
          "A deleted reply draft reached POST /posts",
        );
        if (scenario === "emoji") {
          assert.deepEqual([...emojiRequests].sort(), expectedEmojiRequests);
          console.log(
            "Signed published inline emoji HTTP",
            JSON.stringify(emojiRequests),
          );
        }
        if (scenario === "background") {
          assert(socket);
          assert.deepEqual(socketConnects, [0, 3]);
          assert.equal(resumed, 1);
          assert.equal(backgroundEditReads, 1);
          console.log("Signed background checkpoint resumed at sequence 3");
        }
        completed.push(scenario);
        console.log("Open channel event fixture verified", completed.at(-1));
      } else if (op === "end") {
        if (completed.includes(scenario))
          await until(() => !socket, "Closing the App left its observer open");
        active = false;
        socket?.end();
        socket = undefined;
      } else throw Error(`Unknown event window step ${op}`);
      return true;
    },
    verify() {
      assert.deepEqual(completed, ["crt", "unread", "flat", "emoji"]);
    },
    async handle(req: IncomingMessage, res: ServerResponse, url: URL) {
      if (!active || !url.pathname.startsWith(base)) return false;
      const path = url.pathname.slice(base.length);
      assert.equal(req.headers.authorization, "Bearer fixture-second-session");
      assert.equal(req.headers.cookie, undefined);
      if (path === "posts" && req.method === "POST") submitAttempts++;
      function send(result: unknown) {
        res
          .writeHead(200, { "content-type": "application/json" })
          .end(JSON.stringify(result));
        return true;
      }
      if (scenario === "emoji" && path.startsWith("emoji/")) {
        assert.equal(req.method, "GET");
        if (path.startsWith("emoji/name/")) {
          const name = path.slice("emoji/name/".length);
          const request = `name:${name}`;
          const hold =
            name === "missing-aurora" && !emojiRequests.includes(request);
          emojiRequests.push(request);
          const identity = [emojiNight, emojiTwo, unrelatedEmoji].find(
            (entry) => entry.name === name,
          );
          if (identity) return send(identity);
          const missing = () =>
            res.writeHead(404, { "content-type": "application/json" }).end(
              JSON.stringify({
                id: "app.emoji.get_by_name.no_result",
                status_code: 404,
              }),
            );
          if (hold) releaseMissingEmoji = missing;
          else missing();
          return true;
        }
        const identity = [emojiNight, emojiTwo, unrelatedEmoji].find(
          (entry) => path === `emoji/${entry.id}/image`,
        );
        assert(identity, `Unexpected image request ${path}`);
        emojiRequests.push(`image:${identity.name}`);
        const image = Buffer.from(emojiCatalogPng.prefix, "base64");
        res.writeHead(200, {
          "content-type": "image/png",
          "content-length": image.length,
        });
        if (
          identity === emojiNight &&
          emojiRequests.filter((item) => item === "image:aurora_night")
            .length === 1
        ) {
          res.write(image.subarray(0, 8));
          releaseEmoji = () => res.end(image.subarray(8));
        } else res.end(image);
        return true;
      }
      if (path === `teams/${team}/commands/autocomplete`) {
        assert.equal(req.method, "GET");
        assert.equal(url.search, "");
        return send([]);
      }
      const teamRoute = `users/me/teams/${team}`;
      if (scenario === "background") {
        const read = new RegExp(
          `^${teamRoute}/threads/${one}/read/(\\d+)$`,
          "u",
        ).exec(path);
        if (read) {
          assert.equal(req.method, "PUT");
          threadMarks++;
          return send({
            id: one,
            last_viewed_at: Number(read[1]),
            unread_replies: 0,
            unread_mentions: 0,
          });
        }
      }
      if (path === "users/me/teams")
        return send([
          { id: team, name: "polar", display_name: "Polar", delete_at: 0 },
        ]);
      if (path === "users/me/teams/members")
        return send([
          { team_id: team, user_id: member, roles: "team_user", delete_at: 0 },
        ]);
      if (path === "users/me/preferences") return send([]);
      if (path === `${teamRoute}/channels`)
        return send(
          [
            [channel, "town-square", "Live room"],
            [otherChannel, "other-room", "Other room"],
          ].map(([id, name, display_name]) => ({
            id,
            team_id: team,
            name,
            display_name,
            type: "O",
            delete_at: 0,
          })),
        );
      if (path === `${teamRoute}/channels/members`)
        return send(
          [channel, otherChannel].map((channel_id) => ({
            channel_id,
            user_id: member,
            roles: "channel_user",
          })),
        );
      if (path === `${teamRoute}/channels/categories`)
        return send({
          order: ["k".repeat(26)],
          categories: [
            {
              id: "k".repeat(26),
              team_id: team,
              user_id: member,
              type: "channels",
              display_name: "Channels",
              channel_ids: [channel, otherChannel],
              sorting: "manual",
              sort_order: 0,
              collapsed: false,
              muted: false,
            },
          ],
        });
      if (path === "config/client")
        return send({
          CollapsedThreads: collapsed ? "always_on" : "disabled",
          TeammateNameDisplay: "username",
          EnableUserStatuses: "false",
          WebsocketURL: "",
          WebsocketSecurePort: "443",
        });
      if (path === "license/client") return send({ IsLicensed: "false" });
      if (path === "users/me" || path === `users/${member}`)
        return send({ id: member, username: "reader", roles: "system_user" });
      if (path === "users/ids") {
        const ids = await readJson(req);
        assert(Array.isArray(ids));
        return send(
          ids.map((id) => ({
            id,
            username: id === member ? "reader" : "peer",
          })),
        );
      }
      if (path === "roles/names") {
        const names = await readJson(req);
        assert(Array.isArray(names));
        return send(
          names.map((name) => ({ name, permissions: ["create_post"] })),
        );
      }
      if (path === `channels/${otherChannel}/posts`) {
        const post = {
          ...row("y".repeat(26), "Independent channel position"),
          channel_id: otherChannel,
        };
        return send({
          ...list([]),
          order: [post.id],
          posts: { [post.id]: post },
        });
      }
      if (path === `channels/${channel}/posts`) {
        if (channelDenied) {
          res.writeHead(403, { "content-type": "application/json" }).end(
            JSON.stringify({
              status_code: 403,
              id: "fixture.channel.forbidden",
            }),
          );
          return true;
        }
        const q = url.searchParams;
        const requestedMode = q.get("collapsedThreads") === "true";
        let ids = [...rows.values()]
          .filter((post) => !requestedMode || !post.root_id)
          .reverse()
          .map((post) => post.id);
        const after = q.get("after"),
          before = q.get("before");
        const cursor = after ?? before;
        if (cursor) {
          const at = rows.get(cursor)?.create_at ?? removedAt.get(cursor);
          ids = ids.filter((id) => {
            const post = rows.get(id);
            assert(post);
            return (
              at !== undefined &&
              (after ? post.create_at > at : post.create_at < at)
            );
          });
        } else if (!q.has("since")) {
          reads++;
          lastMode = requestedMode;
          if (holdUnreadOwn) {
            holdUnreadOwn = false;
            releaseUnreadOwn = () => {
              const observed = [...rows.values()]
                .filter((post) => !requestedMode || !post.root_id)
                .reverse()
                .map(({ id }) => id);
              send(list(observed));
            };
            return true;
          }
          if (separateLatest) ids = ids.filter((id) => id.startsWith("g"));
          if (awaiting) {
            awaiting = false;
            const captured = list(ids);
            res.on("close", () => {
              if (!res.writableEnded) cancelled = true;
            });
            respond = () => {
              send(captured);
            };
            return true;
          }
        }
        const page = list(ids);
        if (separateLatest && !cursor && !q.has("since"))
          page.prev_post_id = "m".repeat(26);
        return send(page);
      }
      if (path === `posts/${one}/thread`) {
        threadReads.push({
          query: url.search,
          root: rows.has(one),
          reply: rows.has(reply),
        });
      }
      if (path === `posts/${one}/thread` && rows.has(one)) {
        const fromPost = url.searchParams.get("fromPost");
        let replies = [...rows.values()].filter(
          (post) => post.root_id === one && post.id !== fromPost,
        );
        if (scenario === "background") {
          const direction = url.searchParams.get("direction");
          assert(direction === "up" || direction === "down");
          const sign = direction === "up" ? -1 : 1;
          const from = Number(url.searchParams.get("fromCreateAt"));
          const compare = (
            first: { create_at: number; id?: string },
            second: typeof first,
          ) =>
            sign *
            (first.create_at - second.create_at ||
              (first.id && second.id ? first.id.localeCompare(second.id) : 0));
          if (from)
            replies = replies.filter(
              (post) =>
                compare(post, { create_at: from, id: fromPost ?? undefined }) >
                0,
            );
          replies.sort(compare);
          const count = Number(url.searchParams.get("perPage"));
          assert(count > 0);
          return send({
            ...list([one, ...replies.slice(0, count).map(({ id }) => id)]),
            has_next: replies.length > count,
          });
        }
        return send({
          ...list([one, ...replies.map(({ id }) => id)]),
          has_next: false,
        });
      }
      const post = rows.get(path.slice("posts/".length));
      if (path.startsWith("posts/") && post) {
        if (post.id === one) exactReads++;
        if (scenario === "background" && post.id === two && post.edit_at > 0)
          backgroundEditReads++;
        return send(post);
      }
      res.writeHead(404, { "content-type": "application/json" }).end(
        JSON.stringify({
          id: "fixture.unknown",
          message: path,
          status_code: 404,
        }),
      );
      return true;
    },
  };
}
