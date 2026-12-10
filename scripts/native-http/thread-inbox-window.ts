import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";
import { json, text } from "node:stream/consumers";
import { respondToAccount } from "./account.ts";
import { threadRevisitFixture } from "./thread-revisit.ts";
import { fixtureChannelPosts, respondToWorkspace } from "./workspace.ts";

function signal() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function membershipGate() {
  const arrived = signal();
  const released = signal();
  return {
    arrive: arrived.resolve,
    arrived: arrived.promise,
    release: released.resolve,
    released: released.promise,
  };
}

export function threadInboxWindowFixture(
  isAndroid: () => boolean,
  back: () => Promise<void>,
  imeBack: () => Promise<void>,
  editTouch: (
    action: "show-keyboard" | "tap-action",
    x: number,
    y: number,
  ) => Promise<void>,
  editImeDocked: () => Promise<void>,
  inspectEditIme: () => Promise<void>,
) {
  const prefix = "/inbox-window/api/v4/",
    team = "Team0123456789012345678901",
    channel = "d".repeat(26),
    me = "f".repeat(26),
    other = "j".repeat(26),
    root = "s".repeat(26);
  const make = (
    id: string,
    message: string,
    created: number,
    user: string,
  ) => ({
    id,
    user_id: user,
    channel_id: channel,
    root_id: id === root ? "" : root,
    type: "",
    hashtags: "",
    is_pinned: false,
    delete_at: 0,
    edit_at: 0,
    create_at: created,
    update_at: created,
    message,
  });
  const revisit = threadRevisitFixture(channel, team, other);
  const original = make(root, "## Release checklist", 500, other);
  const old = make("a".repeat(26), "Earlier answer", 550, other);
  const own = make("b".repeat(26), "My later answer", 562, me);
  const fresh = make(
    "h".repeat(26),
    "A new answer from a teammate",
    563,
    other,
  );
  const visits: string[] = [];
  const readReceipt = signal();
  const creationRequests: string[] = [];
  const creationReads = signal();
  const editRequests: string[] = [];
  const archiveRequests: string[] = [];
  const archiveGates = { archive: membershipGate(), restore: membershipGate() };
  let activeArchive: keyof typeof archiveGates | undefined;
  const createdRoom = {
    id: "CreatedReleaseRehearsal".padEnd(26, "0"),
    team_id: team,
    type: "P",
    name: "release-rehearsal-2",
    display_name: "Release rehearsal",
    header: "Weekly status",
    purpose: "Release team",
    delete_at: 0,
  };
  let published = false;
  let currentRoom = createdRoom;
  let viewed = 561;
  let following = true;
  let opening: ReturnType<typeof membershipGate> | undefined;
  async function serve(req: IncomingMessage, res: ServerResponse, url: URL) {
    if (!url.pathname.startsWith(prefix)) return false;
    const path = url.pathname.slice(prefix.length),
      query = Object.fromEntries(url.searchParams);
    if (await revisit(req, res, path, query)) return true;
    const unread = following && viewed < 563 ? 1 : 0;
    const mark = `users/me/teams/${team}/threads/${root}/read/`;
    function send(
      body: object,
      label: string,
      method = "GET",
      status = 200,
      requests = visits,
    ) {
      assert.equal(req.method, method);
      assert.equal(req.headers.authorization, "Bearer fixture-browser-action");
      assert.equal(req.headers.cookie, undefined);
      res
        .writeHead(status, { "Content-Type": "application/json" })
        .end(JSON.stringify(body));
      requests.push(label);
    }
    if (path === "system/ping" && query.step === "inbox-hold-open") {
      assert(!isAndroid() && !opening);
      assert.equal(req.headers.authorization, undefined);
      opening = membershipGate();
      res.writeHead(204).end();
    } else if (path === "system/ping" && query.step === "inbox-open-started") {
      assert(opening && !visits.includes("mark"));
      assert.equal(req.headers.authorization, undefined);
      await opening.arrived;
      res.writeHead(204).end();
    } else if (path === "system/ping" && query.step === "inbox-release-open") {
      assert(opening && !visits.includes("mark"));
      assert.equal(req.headers.authorization, undefined);
      opening.release();
      res.writeHead(204).end();
    } else if (path === "system/ping" && query.step === "inbox-hidden") {
      assert(!isAndroid());
      assert.equal(req.headers.authorization, undefined);
      assert(!visits.includes("mark"));
      assert(
        visits.includes("sync-thread-page") ||
          (visits.includes("before") && visits.includes("after")),
        "The unread replies must come from a signed thread window",
      );
      visits.push("hidden");
      res.writeHead(204).end();
    } else if (path === "system/ping" && query.step === "inbox-back") {
      assert.equal(req.headers.authorization, undefined);
      await back();
      res.writeHead(204).end();
      visits.push("back");
    } else if (path === "system/ping" && query.step === "inbox-read-received") {
      assert.equal(req.headers.authorization, undefined);
      await readReceipt.promise;
      res.writeHead(204).end();
    } else if (path === "system/ping" && query.step === "inbox-verify") {
      console.log("Authenticated inbox requests:", visits.join(", "));
      assert.equal(req.headers.authorization, undefined);
      for (const key of [
        "follow",
        "unfollow",
        "unread",
        "destination",
        "anchor",
      ])
        assert.equal(visits.filter((v) => v === key).length, 1, key);
      const restored =
        !isAndroid() && process.env.UMMKA_CHECK_MACOS_INBOX_FOCUS === "1";
      const marked = isAndroid() || restored;
      assert.equal(
        visits.filter((v) => v === "hidden").length,
        isAndroid() ? 0 : 1,
      );
      assert.equal(
        visits.filter((v) => v === "back").length,
        isAndroid() ? 1 : 0,
      );
      assert.equal(visits.filter((v) => v === "mark").length, marked ? 1 : 0);
      if (restored) {
        // AppKit brings the hidden window forward, then restores it from the Dock.
        // On restore the local read may supersede an in-flight list read.
        const firstFocus = visits.slice(
          visits.indexOf("unread") + 1,
          visits.indexOf("hidden"),
        );
        const secondFocus = visits.slice(
          visits.indexOf("hidden") + 1,
          visits.indexOf("unfollow"),
        );
        for (const phase of [firstFocus, secondFocus]) {
          assert(
            phase.includes("totals") && phase.includes("followed"),
            JSON.stringify(phase),
          );
        }
        assert(!firstFocus.includes("mark"));
        assert(secondFocus.includes("mark"));
      } else {
        // In addition to the inbox, the Mac Dock fetches totals on login and on both subscription changes.
        assert.equal(
          visits.filter((v) => v === "totals").length,
          isAndroid() ? 4 : 6,
        );
        assert(visits.filter((v) => v === "followed").length >= 2);
      }
      assert(
        visits.indexOf("unfollow") < visits.indexOf("follow") && following,
      );
      assert(visits.lastIndexOf("totals") > visits.indexOf("follow"));
      // A second signed session makes the discussion unread before the list reopens.
      viewed = 561;
      res.writeHead(204).end();
    } else if (path === "system/ping" && query.step === "inbox-bulk-verify") {
      assert.equal(req.headers.authorization, undefined);
      assert.equal(visits.filter((v) => v === "bulk-read").length, 1);
      const refreshed = visits.slice(visits.indexOf("bulk-read") + 1);
      assert(refreshed.includes("totals") && refreshed.includes("followed"));
      res.writeHead(204).end();
    } else if (path === "system/ping" && query.step?.startsWith("directory-")) {
      assert.equal(req.method, "GET");
      assert.equal(req.headers.authorization, undefined);
      if (query.step === "directory-create-tap") {
        assert.ok(isAndroid());
        const point = /^([1-9]\d{0,3}),([1-9]\d{0,3})$/u.exec(query.point);
        assert.ok(point);
        await editTouch("tap-action", Number(point[1]), Number(point[2]));
      } else if (query.step === "directory-create-ime-back") {
        assert.ok(isAndroid());
        assert.equal(query.point, undefined);
        await imeBack();
        creationRequests.push("ime-back");
      } else if (
        query.step === "directory-create-list-back" ||
        query.step === "directory-create-back"
      ) {
        assert.ok(isAndroid());
        assert.equal(query.point, undefined);
        assert.ok(!creationRequests.includes("occupied"));
        assert.ok(!creationRequests.includes("created"));
        await back();
        creationRequests.push(
          query.step === "directory-create-list-back"
            ? "list-back"
            : "modal-back",
        );
      } else if (query.step === "directory-create-release") {
        assert.ok(!published);
        assert.ok(creationRequests.includes("created"));
        // The form can report that the channel is absent while its parallel
        // membership request is still in flight. Publish only after both reads.
        await creationReads.promise;
        published = true;
      } else {
        assert.equal(query.step, "directory-create-verify");
        assert.ok(published);
        assert.deepEqual(
          creationRequests.filter((request) => request.endsWith("-back")),
          isAndroid() ? ["ime-back", "list-back", "modal-back"] : [],
        );
        assert.equal(
          creationRequests.filter((request) => request === "occupied").length,
          1,
        );
        assert.equal(
          creationRequests.filter((request) => request === "created").length,
          1,
        );
        assert.equal(
          creationRequests.filter((request) => request === "history").length,
          1,
        );
        console.log(
          "Authenticated directory requests:",
          creationRequests.join(", "),
        );
      }
      res.writeHead(204).end();
    } else if (
      path === "system/ping" &&
      query.step?.startsWith("channel-edit-")
    ) {
      assert.equal(req.method, "GET");
      assert.equal(req.headers.authorization, undefined);
      if (query.step === "channel-edit-verify") {
        assert.equal(editRequests.filter((step) => step === "patch").length, 1);
        assert.ok(
          editRequests.indexOf("channels") > editRequests.indexOf("patch"),
        );
        assert.ok(
          editRequests.indexOf("members") > editRequests.indexOf("patch"),
        );
        assert.deepEqual(
          editRequests.filter((step) => step.endsWith("-back")),
          isAndroid() ? ["menu-back", "ime-back", "form-back"] : [],
        );
        assert.equal(
          editRequests.filter((step) => step === "keyboard-ready").length,
          isAndroid() ? 2 : 0,
        );
        console.log(
          "Authenticated channel edit requests:",
          editRequests.join(", "),
        );
      } else {
        assert.ok(isAndroid());
        if (query.step === "channel-edit-ime-diagnostics") {
          await inspectEditIme();
        } else if (query.step === "channel-edit-keyboard-ready") {
          assert.equal(query.point, undefined);
          await editImeDocked();
          editRequests.push("keyboard-ready");
        } else if (query.step === "channel-edit-ime-back") {
          assert.equal(query.point, undefined);
          await imeBack();
          editRequests.push("ime-back");
        } else if (
          query.step === "channel-edit-show-keyboard" ||
          query.step === "channel-edit-tap-action"
        ) {
          const point = /^([1-9]\d{0,3}),([1-9]\d{0,3})$/u.exec(query.point);
          assert.ok(point);
          const x = Number(point[1]),
            y = Number(point[2]);
          await editTouch(
            query.step === "channel-edit-show-keyboard"
              ? "show-keyboard"
              : "tap-action",
            x,
            y,
          );
        } else {
          assert(
            query.step === "channel-edit-menu-back" ||
              query.step === "channel-edit-form-back",
          );
          await back();
          editRequests.push(query.step.slice("channel-edit-".length));
        }
      }
      res.writeHead(204).end();
    } else if (
      path === "system/ping" &&
      query.step?.startsWith("channel-archive-")
    ) {
      assert.equal(req.method, "GET");
      assert.equal(req.headers.authorization, undefined);
      if (query.step === "channel-archive-back") {
        assert.ok(isAndroid());
        await back();
        archiveRequests.push("form-back");
      } else if (query.step === "channel-archive-release") {
        assert(activeArchive);
        const gate = archiveGates[activeArchive];
        await gate.arrived;
        assert(!archiveRequests.includes(`${activeArchive}-release`));
        archiveRequests.push(`${activeArchive}-release`);
        gate.release();
      } else {
        assert.equal(query.step, "channel-archive-verify");
        assert.deepEqual(
          archiveRequests.filter(
            (step) => step === "archive" || step === "restore",
          ),
          ["archive", "restore"],
        );
        assert.equal(
          archiveRequests.filter((step) => step === "form-back").length,
          Number(isAndroid()),
        );
        for (const action of ["archive", "restore"])
          for (const field of ["channels", "members"])
            assert(
              archiveRequests.indexOf(`${action}-${field}`) >
                archiveRequests.indexOf(action),
            );
        console.log(
          "Authenticated archive requests:",
          archiveRequests.join(", "),
        );
      }
      res.writeHead(204).end();
    } else if (path === "channels" && req.method === "POST") {
      const body = await json(req);
      assert(body && typeof body === "object" && "name" in body);
      const taken = body.name === "release-rehearsal";
      const { id: _id, delete_at: _deletedAt, ...properties } = createdRoom;
      assert.deepEqual(query, {});
      assert.deepEqual(body, {
        ...properties,
        name: taken ? "release-rehearsal" : createdRoom.name,
      });
      if (taken)
        send(
          {
            id: "store.sql_channel.save_channel.exists.app_error",
            message: "Name is taken",
            status_code: 400,
          },
          "occupied",
          "POST",
          400,
          creationRequests,
        );
      else send(createdRoom, "created", "POST", 201, creationRequests);
    } else if (path === `channels/${createdRoom.id}/patch`) {
      assert.ok(published);
      assert.deepEqual(query, {});
      const changes = { display_name: "Release runway", header: "" };
      assert.deepEqual(await json(req), changes);
      currentRoom = {
        ...currentRoom,
        ...changes,
        purpose: "Description from a teammate",
      };
      send(currentRoom, "patch", "PUT", 200, editRequests);
    } else if (
      path === `channels/${createdRoom.id}` &&
      req.method === "DELETE"
    ) {
      assert.ok(
        published &&
          editRequests.includes("patch") &&
          currentRoom.delete_at === 0,
      );
      assert.deepEqual(query, {});
      assert.equal(await text(req), "");
      currentRoom = { ...currentRoom, delete_at: 1710000000000 };
      activeArchive = "archive";
      send({ status: "OK" }, "archive", "DELETE", 200, archiveRequests);
    } else if (path === `channels/${createdRoom.id}/restore`) {
      assert.ok(published && currentRoom.delete_at > 0);
      assert.ok(
        archiveRequests.includes("archive-channels") &&
          archiveRequests.includes("archive-members"),
      );
      assert.deepEqual(query, {});
      assert.equal(await text(req), "");
      currentRoom = { ...currentRoom, delete_at: 0 };
      activeArchive = "restore";
      send(currentRoom, "restore", "POST", 200, archiveRequests);
    } else if (path === `channels/${createdRoom.id}/posts`) {
      assert.ok(creationRequests.includes("published-channels"));
      assert.ok(creationRequests.includes("published-members"));
      const post = {
        ...make("e".repeat(26), "Created channel history", 563, me),
        channel_id: createdRoom.id,
        root_id: "",
      };
      send(
        fixtureChannelPosts(url, {
          order: [post.id],
          posts: { [post.id]: post },
          first_inaccessible_post_time: 0,
          prev_post_id: "",
          next_post_id: "",
        }),
        url.searchParams.has("since") ? "history-delta" : "history",
        "GET",
        200,
        creationRequests,
      );
    } else if (path === `users/me/teams/${team}/threads`) {
      if (query.totalsOnly) {
        assert.deepEqual(query, { totalsOnly: "true" });
        send(
          {
            total: Number(following),
            total_unread_threads: unread,
            total_unread_mentions: unread ? 99 : 0,
            total_unread_urgent_mentions: 0,
            threads: null,
          },
          "totals",
        );
      } else {
        assert.ok(query.unread === "true" || query.unread === "false");
        assert.deepEqual(query, {
          per_page: "25",
          threadsOnly: "true",
          extended: "true",
          unread: query.unread,
        });
        send(
          {
            total: 0,
            total_unread_threads: 0,
            total_unread_mentions: 0,
            total_unread_urgent_mentions: 0,
            threads: [
              {
                id: root,
                reply_count: 3,
                last_reply_at: 563,
                last_viewed_at: viewed,
                delete_at: 0,
                unread_replies: unread,
                unread_mentions: unread ? 99 : 0,
                is_urgent: false,
                participants: [{ id: other }],
                post: original,
              },
            ].filter(() => following && (unread || query.unread === "false")),
          },
          query.unread === "true" ? "unread" : "followed",
        );
      }
    } else if (path === `users/me/teams/${team}/threads/${root}`) {
      assert.deepEqual(query, {});
      if (following)
        send(
          {
            id: root,
            delete_at: 0,
            post: original,
            last_viewed_at: viewed,
            unread_replies: unread,
            unread_mentions: unread ? 99 : 0,
          },
          "membership",
        );
      else
        send(
          { message: "Thread membership not found" },
          "missing-membership",
          "GET",
          404,
        );
    } else if (path === `users/me/teams/${team}/threads/${root}/following`) {
      const method = req.method;
      assert(method === "PUT" || method === "DELETE");
      assert.deepEqual(query, {});
      assert.equal(await text(req), "");
      following = method === "PUT";
      send({ status: "OK" }, following ? "follow" : "unfollow", method);
    } else if (path === `posts/${root}/info`) {
      if (opening) {
        opening.arrive();
        await opening.released;
      }
      send(
        {
          channel_id: channel,
          channel_type: "P",
          channel_display_name: "Design",
          has_joined_channel: true,
          team_id: team,
          team_type: "O",
          team_display_name: "Browser team",
          has_joined_team: true,
        },
        "destination",
      );
    } else if (path === `posts/${root}`) {
      send(original, "anchor");
    } else if (
      path === `posts/${root}/thread` &&
      (query.fromPost || !query.fromCreateAt)
    ) {
      const rootPost = { ...original, is_following: following };
      const all = [old, own, fresh];
      const up = query.direction === "up";
      assert.equal(query.perPage, "60");
      if (query.fromPost)
        assert.ok(
          all.some(
            (row) =>
              row.id === query.fromPost &&
              row.create_at === Number(query.fromCreateAt),
          ),
        );
      const candidates = all.filter(
        (row) =>
          !query.fromCreateAt ||
          (up
            ? row.create_at < Number(query.fromCreateAt)
            : row.create_at > Number(query.fromCreateAt)),
      );
      if (up) candidates.reverse();
      const page = [rootPost, ...candidates.slice(0, 60)];
      send(
        {
          order: page.map((row) => row.id),
          posts: Object.fromEntries(page.map((row) => [row.id, row])),
          first_inaccessible_post_time: 0,
          has_next: candidates.length > 60,
        },
        "sync-thread-page",
      );
    } else if (path === `posts/${root}/thread`) {
      const up = query.direction === "up";
      assert.deepEqual(query, {
        direction: up ? "up" : "down",
        fromCreateAt: up ? "562" : "561",
        perPage: "60",
        collapsedThreads: "true",
      });
      const rows = up ? [old] : [own, fresh],
        posts = Object.fromEntries(
          [{ ...original, is_following: following }, ...rows].map((p) => [
            p.id,
            p,
          ]),
        );
      send(
        {
          order: [root, ...rows.map((p) => p.id)],
          posts,
          first_inaccessible_post_time: 0,
          prev_post_id: "",
          next_post_id: "",
          has_next: false,
        },
        up ? "before" : "after",
      );
    } else if (path === `users/me/teams/${team}/threads/read`) {
      assert.equal(await text(req), "");
      viewed = 563;
      send({ status: "OK" }, "bulk-read", "PUT");
    } else if (path.startsWith(mark)) {
      assert.equal(await text(req), "");
      const next = Number(path.slice(mark.length));
      assert(Number.isSafeInteger(next) && next > 563);
      viewed = next;
      send(
        {
          id: root,
          last_viewed_at: viewed,
          unread_replies: 0,
          unread_mentions: 0,
        },
        "mark",
        "PUT",
      );
      readReceipt.resolve();
    } else if (path === "users/ids") {
      const ids = await json(req);
      assert(
        Array.isArray(ids) && ids.every((id) => id === me || id === other),
      );
      send(
        ids.map((id) => ({
          id,
          username: id === me ? "fixture-author" : "alexandria-montgomery",
          update_at: 100,
        })),
        "profiles",
        "POST",
      );
    } else {
      const common = new URL(url);
      common.pathname = "/browser-action-check/api/v4/" + path;
      const membershipState = published ? "published" : "before-publication";
      const channelList = path === `users/me/teams/${team}/channels`;
      const channelMembers = path === `users/me/teams/${team}/channels/members`;
      if (activeArchive && channelList) {
        const gate = archiveGates[activeArchive];
        gate.arrive();
        await gate.released;
      }
      const shared =
        (await respondToWorkspace(req, res, common, me, true, {
          creation: published ? { channel: currentRoom } : {},
          presencePeers: [other],
        })) ?? respondToAccount(req, res, common, me, () => {});
      assert(shared, "Unhandled thread inbox request " + path);
      if (
        creationRequests.includes("created") &&
        (channelList || channelMembers)
      ) {
        creationRequests.push(`${membershipState}-${path.split("/").at(-1)}`);
        if (
          creationRequests.includes("before-publication-channels") &&
          creationRequests.includes("before-publication-members")
        )
          creationReads.resolve();
        if (editRequests.includes("patch"))
          editRequests.push(channelMembers ? "members" : "channels");
        if (activeArchive)
          archiveRequests.push(
            `${activeArchive}-${channelMembers ? "members" : "channels"}`,
          );
      }
    }
    return true;
  }
  return serve;
}
