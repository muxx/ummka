import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";

export async function respondToChannelView(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  channel: string,
  teamId: string,
  userId: string,
  holdAnchor: () => Promise<void>,
) {
  const storedChannel = "unreadstoredchannel".padEnd(26, "0");
  const storedPost = (time: number) => ({
    id: `unreadstored${time}`.padEnd(26, "0"),
    channel_id: storedChannel,
    user_id: time === 60 ? userId : "foreignunreaduser".padEnd(26, "0"),
    root_id: "",
    create_at: time,
    update_at: time,
    edit_at: 0,
    delete_at: 0,
    type: "",
    message: `Post ${time}`,
    props: {},
    hashtags: "",
    is_pinned: false,
  });
  if (url.pathname === `/team/chat/api/v4/posts/${storedPost(70).id}`) {
    assert.equal(request.method, "GET");
    assert.equal(
      request.headers.authorization,
      "Bearer fixture-prefixed-session",
    );
    await holdAnchor();
    response
      .writeHead(200, { "Content-Type": "application/json" })
      .end(JSON.stringify(storedPost(70)));
    return "stored-unread-held-anchor";
  }
  if (
    url.pathname ===
    `/team/chat/api/v4/users/me/channels/${storedChannel}/posts/unread`
  ) {
    assert.equal(request.method, "GET");
    assert.equal(
      request.headers.authorization,
      "Bearer fixture-prefixed-session",
    );
    if (
      url.searchParams.get("limit_after") === "1" &&
      url.searchParams.get("limit_before") === "0"
    ) {
      response.writeHead(200, { "Content-Type": "application/json" }).end(
        JSON.stringify({
          order: [],
          posts: {},
          next_post_id: "",
          prev_post_id: "",
          first_inaccessible_post_time: 75,
        }),
      );
      return "stored-unread-cutoff";
    }
    assert.deepEqual(Object.fromEntries(url.searchParams), {
      limit_before: "2",
      limit_after: "3",
      skipFetchThreads: "false",
      collapsedThreads: "false",
      collapsedThreadsExtended: "false",
    });
    const rows = [80, 70, 60, 50].map(storedPost);
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(
      JSON.stringify({
        order: rows.map((p) => p.id),
        posts: Object.fromEntries(rows.map((p) => [p.id, p])),
        next_post_id: "",
        prev_post_id: "",
        first_inaccessible_post_time: 30,
      }),
    );
    return "stored-unread-window";
  }
  if (
    url.pathname ===
    `/team/chat/api/v4/users/me/channels/${channel}/posts/unread`
  ) {
    assert.equal(request.method, "GET");
    assert.equal(
      request.headers.authorization,
      "Bearer fixture-prefixed-session",
    );
    assert.deepEqual(Object.fromEntries(url.searchParams), {
      limit_before: "4",
      limit_after: "6",
      collapsedThreads: "true",
    });
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(
      JSON.stringify({
        order: [],
        posts: {},
        first_inaccessible_post_time: 123,
      }),
    );
    return "unread-channel-page";
  }
  const single = "/api/v4/channels/members/me/view";
  const bulk = "/team/chat/api/v4/channels/members/me/mark_read";
  const unread = `/team/chat/api/v4/users/me/posts/${"p".repeat(26)}/set_unread`;
  if (![single, bulk, unread].includes(url.pathname)) return;
  const prefix = url.pathname !== single;
  assert.equal(request.method, "POST");
  assert.equal(
    request.headers.authorization,
    prefix ? "Bearer fixture-prefixed-session" : "Bearer fixture-root-session",
  );
  assert.equal(request.headers.cookie, undefined);
  assert.equal(request.headers["content-type"], "application/json");
  assert.equal(url.search, "");
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk);
  const other = "v".repeat(26);
  const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (url.pathname === unread) {
    assert.deepEqual(body, { collapsed_threads_supported: true });
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(
      JSON.stringify({
        user_id: userId,
        team_id: teamId,
        channel_id: channel,
        msg_count: 27,
        mention_count: 7,
        msg_count_root: 24,
        mention_count_root: 3,
        urgent_mention_count: 2,
        last_viewed_at: 110,
      }),
    );
    return "set-post-unread";
  }
  if (url.pathname === single && body?.channel_id === "") {
    assert.deepEqual(body, {
      channel_id: "",
      collapsed_threads_supported: true,
    });
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ status: "OK", last_viewed_at_times: {} }));
    return "clear-channel-view";
  }
  assert.deepEqual(
    body,
    prefix
      ? [channel, other]
      : { channel_id: channel, collapsed_threads_supported: true },
  );
  response.writeHead(200, { "Content-Type": "application/json" });
  response.end(
    JSON.stringify({
      status: "OK",
      last_viewed_at_times: prefix
        ? { [channel]: 123, [other]: 126 }
        : { [channel]: 121 },
    }),
  );
  return prefix ? "bulk-channel-view" : "single-channel-view";
}
