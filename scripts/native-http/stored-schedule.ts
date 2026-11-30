import assert from "node:assert/strict";
import { type EventEmitter, once } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";

export function storedScheduleFixture(events: EventEmitter, owner: string) {
  const team = "m".repeat(26);
  const other = "n".repeat(26);
  const root = "r".repeat(26);
  const old = once(events, "release-schedule-team-a");
  const requests: string[] = [];
  let withoutDirect = 0;
  const primary = "/schedule-storage";
  const peer = "/schedule-storage-peer";
  const groups = [team, other];
  function response(res: ServerResponse, json: object, status = 200) {
    res
      .writeHead(status, { "Content-Type": "application/json" })
      .end(JSON.stringify(json));
  }
  function post(id: string, title: string, userId = owner, direct = false) {
    return {
      id,
      user_id: userId,
      channel_id: (direct ? "d" : "k").repeat(26),
      root_id: direct ? "" : root,
      message: title,
      create_at: 1234,
      update_at: 1235,
      delete_at: 0,
      scheduled_at: 1600,
      processed_at: 2000,
      error_code: direct ? "" : "no_channel_member",
      props: { nested: [false, { preserved: true }, null] },
      ...(direct && {
        repeat_type: "weekly",
        repeat_timezone: "Europe/Paris",
      }),
    };
  }
  return {
    async handle(req: IncomingMessage, res: ServerResponse, url: URL) {
      const isPeer = url.pathname.startsWith(`${peer}/`);
      const installation = isPeer ? peer : primary;
      if (
        !url.pathname.startsWith(`${installation}/api/v4/posts/scheduled/team/`)
      )
        return false;
      const group = url.pathname.split("/").at(-1);
      assert.ok(group && groups.includes(group));
      assert.equal(req.method, "GET");
      assert.equal(
        req.headers.authorization,
        isPeer ? "Bearer schedule-storage-peer" : "Bearer schedule-storage",
      );
      assert.equal(req.headers.cookie, undefined);
      const include = url.searchParams.get("includeDirectChannels");
      assert.ok(include === "true" || include === "false");
      assert.equal(url.search, `?includeDirectChannels=${include}`);
      requests.push(`${installation}/${group}/${include}`);
      if (isPeer) {
        assert.equal(group, team);
        assert.equal(include, "true");
        response(res, {
          [team]: [post("s".repeat(26), "Separate login", "b".repeat(26))],
          directChannels: [],
        });
      } else if (group === other) {
        assert.equal(include, "true");
        response(res, {
          [other]: [post("z".repeat(26), "Other team")],
          directChannels: [post("f".repeat(26), "Newer direct", owner, true)],
        });
      } else if (include === "true") {
        events.emit("schedule-old-team-received");
        await old;
        response(res, {
          [team]: [
            post("w".repeat(26), "Later ID in the same thread"),
            post("v".repeat(26), "Earlier ID in the same thread"),
          ],
          directChannels: [post("j".repeat(26), "Stale direct", owner, true)],
        });
      } else {
        switch (++withoutDirect) {
          case 1:
            response(
              res,
              { status_code: 403, id: "api.context.permissions.app_error" },
              403,
            );
            break;
          case 2:
            res.once("close", () => events.emit("schedule-cancelled-closed"));
            events.emit("schedule-cancelled-received");
            break;
          case 3:
            response(res, { [team]: [] });
            break;
          default:
            assert.fail("Unexpected network read during local schedule lookup");
        }
      }
      return true;
    },
    verify() {
      assert.deepEqual(requests, [
        `${primary}/${team}/true`,
        `${primary}/${other}/true`,
        `${primary}/${team}/false`,
        `${primary}/${team}/false`,
        `${primary}/${team}/false`,
        `${peer}/${team}/true`,
      ]);
      console.log(
        "Signed schedule snapshots verified two accounts, cross-team order, absence, refusal, cancellation and zero offline HTTP.",
      );
    },
  };
}
