import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";
import { omittedProfileSample } from "../webview-check/profile-batch-sample.ts";

export async function respondToChannelMembers(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  channelId: string,
  userId: string,
) {
  const group = "j".repeat(26);
  const peers = ["p".repeat(26), "q".repeat(26)];
  const groupMembers =
    url.pathname === `/team/chat/api/v4/channels/${group}/members`;
  const profileBatch =
    url.pathname === "/team/chat/api/v4/users/ids" && !url.search;
  if (groupMembers || profileBatch) {
    assert.equal(
      request.headers.authorization,
      "Bearer fixture-prefixed-session",
    );
    assert.equal(request.headers.cookie, undefined);
    if (groupMembers) {
      assert.equal(request.method, "GET");
      assert.equal(url.search, "?page=0&per_page=9");
      const rows = [userId, ...peers].map((id) => ({
        channel_id: group,
        user_id: id,
      }));
      response
        .writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify(rows));
      return "private-roster-members";
    }
    assert.equal(request.method, "POST");
    assert.equal(request.headers["content-type"], "application/json");
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const ids = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (
      Array.isArray(ids) &&
      ids.length === 1 &&
      ids[0] === omittedProfileSample.id
    ) {
      response.writeHead(200, { "Content-Type": "application/json" }).end("[]");
      return "profile-batch-id-omitted";
    }
    assert.deepEqual(ids, peers);
    response.writeHead(200, { "Content-Type": "application/json" }).end(
      JSON.stringify([
        { id: peers[1], username: "retired", delete_at: 12 },
        {
          id: peers[0],
          username: "remote-peer",
          remote_id: "r".repeat(26),
          props: { RemoteUsername: "remote.user" },
        },
      ]),
    );
    return "private-roster-profiles";
  }
  const route = `/api/v4/channels/${channelId}/members`;
  if (url.pathname === `/team/chat${route}/me/notify_props`) {
    assert.equal(request.method, "PUT");
    assert.equal(url.search, "");
    assert.equal(request.headers.cookie, undefined);
    assert.equal(
      request.headers.authorization,
      "Bearer fixture-prefixed-session",
    );
    assert.equal(request.headers["content-type"], "application/json");
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    assert.deepEqual(JSON.parse(Buffer.concat(chunks).toString("utf8")), {
      desktop_notification_sound: "Crackle",
      channel_auto_follow_threads: "on",
    });
    response
      .writeHead(200, { "Content-Type": "application/json" })
      .end(JSON.stringify({ status: "OK" }));
    return "member-notifications";
  }
  const self = url.pathname === `${route}/me`;
  const single = url.pathname === `/team/chat${route}/${userId}`;
  const page = url.pathname === route;
  const batch = url.pathname === `/team/chat${route}/ids`;
  const add = url.pathname === `/team/chat${route}`;
  const remove = single && request.method === "DELETE";
  if (!self && !single && !page && !batch && !add) return;
  assert.equal(
    request.method,
    add || batch ? "POST" : remove ? "DELETE" : "GET",
  );
  assert.equal(url.search, page ? "?page=2&per_page=3" : "");
  assert.equal(request.headers.cookie, undefined);
  assert.equal(
    request.headers.authorization,
    self || page
      ? "Bearer fixture-root-session"
      : "Bearer fixture-prefixed-session",
  );
  const member = {
    user_id: userId,
    channel_id: channelId,
    roles: "channel_user",
    scheme_user: true,
    last_viewed_at: 101,
    msg_count: 18,
    msg_count_root: 13,
    mention_count: 6,
    mention_count_root: 3,
    urgent_mention_count: 2,
    notify_props: { mark_unread: "mention" },
  };
  const other = "v".repeat(26);
  if (remove) {
    response
      .writeHead(200, { "Content-Type": "application/json" })
      .end(JSON.stringify({ status: "OK" }));
    return "member-remove";
  }
  if (batch || add) {
    assert.equal(request.headers["content-type"], "application/json");
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    assert.equal(
      Buffer.concat(chunks).toString("utf8"),
      JSON.stringify(
        add
          ? { user_id: userId, post_root_id: "r".repeat(26) }
          : [other, userId],
      ),
    );
  }
  const payload = page
    ? [member]
    : batch
      ? [member, { ...member, user_id: other }]
      : member;
  response
    .writeHead(add ? 201 : 200, { "Content-Type": "application/json" })
    .end(JSON.stringify(payload));
  if (add) return "member-add";
  if (page) return "members-page";
  if (batch) return "members-batch";
  return self ? "member-self" : "member-id";
}
