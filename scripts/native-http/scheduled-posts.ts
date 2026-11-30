import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";
import { json } from "node:stream/consumers";
import {
  deniedTeam,
  disconnectedMessage,
  scheduledDirect,
  scheduledDraft,
  scheduledLost,
  scheduledReply,
  scheduledTime,
  scheduleTeam,
} from "../webview-check/scheduled-posts.ts";

export function scheduledPostsFixture(
  prefix: string,
  userId: string,
  token: string,
  repeating: boolean,
) {
  const draft = {
    channel_id: scheduledDraft.channelId,
    root_id: scheduledDraft.rootId,
    message: scheduledDraft.message,
    file_ids: scheduledDraft.fileIds,
    props: scheduledDraft.props,
    metadata: scheduledDraft.metadata,
    priority: scheduledDraft.priority,
    scheduled_at: scheduledTime,
  };
  const receipt = {
    id: scheduledReply,
    user_id: userId,
    create_at: scheduledTime - 2,
    update_at: scheduledTime - 2,
    delete_at: 0,
    processed_at: 0,
    error_code: "",
    ...(repeating && { repeat_type: "", repeat_timezone: "", type: "" }),
  };
  const personal = {
    ...receipt,
    id: scheduledDirect,
    channel_id: "p".repeat(26),
    root_id: "",
    message: "Personal scheduled post",
    props: null,
    scheduled_at: scheduledTime,
    ...(repeating && {
      repeat_type: "weekly",
      repeat_timezone: "Europe/Paris",
    }),
  };

  const list = "/api/v4/posts/scheduled/team";
  const mutate = "/api/v4/posts/schedule";
  let team: Record<string, unknown>[] = [];
  let personalPost = personal;
  let posted = 0;
  const requests: string[] = [];
  function respond(res: ServerResponse, status: number, body: unknown) {
    res
      .writeHead(status, { "Content-Type": "application/json" })
      .end(JSON.stringify(body));
  }
  return {
    async handle(req: IncomingMessage, res: ServerResponse, url: URL) {
      const profile =
        url.pathname === `${prefix}/api/v4/users/me` &&
        requests.length === 1 &&
        requests[0] ===
          `GET ${list}/${scheduleTeam}?includeDirectChannels=false`;
      if (!profile && !url.pathname.startsWith(`${prefix}${mutate}`))
        return false;
      assert.equal(req.headers.authorization, `Bearer ${token}`);
      assert.equal(req.headers.cookie, undefined);
      const path = url.pathname.slice(prefix.length);
      requests.push(`${req.method} ${path}${url.search}`);
      if (profile) {
        assert.equal(req.method, "GET");
        assert.equal(url.search, "");
        respond(res, 200, {
          id: userId,
          timezone: {
            useAutomaticTimezone: "false",
            manualTimezone: "America/New_York",
            automaticTimezone: "Asia/Tokyo",
          },
        });
      } else if (req.method === "GET") {
        if (path === `/api/v4/posts/scheduled/team/${deniedTeam}`) {
          respond(res, 403, {
            status_code: 403,
            id: "api.context.permissions.app_error",
          });
        } else {
          assert.equal(path, `/api/v4/posts/scheduled/team/${scheduleTeam}`);
          assert.match(url.search, /^\?includeDirectChannels=(true|false)$/u);
          respond(res, 200, {
            [scheduleTeam]: team,
            ...(url.searchParams.get("includeDirectChannels") === "true" && {
              directChannels: [personalPost],
            }),
          });
        }
      } else if (req.method === "POST") {
        assert.equal(path, "/api/v4/posts/schedule");
        assert.equal(url.search, "");
        assert.equal(req.headers["content-type"], "application/json");
        const body = await json(req);
        if (++posted === 1) {
          assert.deepEqual(body, draft);
          team = [{ ...receipt, ...draft }];
          respond(res, 201, team[0]);
        } else {
          assert.equal(
            posted,
            2,
            "Never send a second POST after a lost receipt",
          );
          assert.deepEqual(body, {
            channel_id: draft.channel_id,
            message: disconnectedMessage,
            scheduled_at: scheduledTime,
          });
          team = [
            {
              ...receipt,
              ...body,
              id: scheduledLost,
              root_id: "",
              props: null,
            },
          ];
          req.socket.destroy();
        }
      } else if (req.method === "PUT") {
        assert.equal(url.search, "");
        assert.equal(req.headers["content-type"], "application/json");
        const body = await json(req);
        const { id, create_at, user_id } = receipt;
        if (path === `/api/v4/posts/schedule/${scheduledDirect}`) {
          assert.ok(repeating);
          assert.ok(body && typeof body === "object");
          const recurrence =
            "repeat_type" in body && body.repeat_type === "" ? "" : "weekly";
          assert.deepEqual(body, {
            id: scheduledDirect,
            user_id,
            create_at,
            channel_id: personal.channel_id,
            root_id: "",
            message: personal.message,
            props: null,
            scheduled_at: scheduledTime + 9000,
            type: "",
            ...(recurrence === "" && { repeat_type: "", repeat_timezone: "" }),
          });
          personalPost = {
            ...personal,
            ...body,
            repeat_type: recurrence,
            repeat_timezone: recurrence === "" ? "" : "Europe/Paris",
          };
          respond(res, 201, personalPost);
        } else {
          assert.equal(path, `/api/v4/posts/schedule/${id}`);
          assert.deepEqual(body, {
            ...draft,
            id,
            user_id,
            create_at,
            scheduled_at: scheduledTime,
            ...(repeating && {
              repeat_type: "",
              repeat_timezone: "",
              type: "",
            }),
          });
          team = [{ ...receipt, ...body, update_at: scheduledTime - 1 }];
          respond(res, 201, team[0]);
        }
      } else {
        assert.equal(req.method, "DELETE");
        assert.equal(url.search, "");
        assert.equal(
          await req
            .iterator()
            .next()
            .then(({ done }) => done),
          true,
        );
        if (path === `/api/v4/posts/schedule/${deniedTeam}`) {
          respond(res, 403, {
            status_code: 403,
            id: "app.delete_scheduled_post.delete_permission.error",
          });
        } else {
          assert.equal(path, `/api/v4/posts/schedule/${scheduledReply}`);
          respond(res, 201, team.shift());
        }
      }
      return true;
    },
    verify() {
      assert.deepEqual(requests, [
        `GET ${list}/${scheduleTeam}?includeDirectChannels=false`,
        "GET /api/v4/users/me",
        `POST ${mutate}`,
        `GET ${list}/${scheduleTeam}?includeDirectChannels=true`,
        ...(repeating
          ? [
              `PUT ${mutate}/${scheduledDirect}`,
              `PUT ${mutate}/${scheduledDirect}`,
            ]
          : []),
        `PUT ${mutate}/${scheduledReply}`,
        `DELETE ${mutate}/${scheduledReply}`,
        `POST ${mutate}`,
        `GET ${list}/${scheduleTeam}?includeDirectChannels=true`,
        `GET ${list}/${deniedTeam}?includeDirectChannels=false`,
        `DELETE ${mutate}/${deniedTeam}`,
      ]);
    },
  };
}
