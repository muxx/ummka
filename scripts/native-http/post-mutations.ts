import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { submissionFixture } from "./submit-post.ts";

export async function respondToPostMutation(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  channel: string,
  user: string,
  submissions: ReturnType<typeof submissionFixture>,
) {
  const root = "ownpostroot".padEnd(26, "0");
  const replyId = "ownpostreply".padEnd(26, "0");
  const replyPath = `/team/chat/api/v4/posts/${replyId}`;
  const rootRemove =
    req.method === "DELETE" &&
    url.pathname === `/team/chat/api/v4/posts/${root}`;
  const history = url.pathname === `${replyPath}/edit_history`;
  if (
    rootRemove ||
    history ||
    url.pathname === replyPath ||
    url.pathname === `${replyPath}/patch`
  ) {
    const patch = url.pathname.endsWith("/patch");
    assert.equal(req.method, history ? "GET" : patch ? "PUT" : "DELETE");
    assert.equal(req.headers.authorization, "Bearer fixture-prefixed-session");
    assert.equal(req.headers.cookie, undefined);
    assert.equal(url.search, "");
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    if (history) {
      assert.equal(body.length, 0);
      const earlier = {
        id: "b".repeat(26),
        original_id: replyId,
        user_id: user,
        channel_id: channel,
        root_id: root,
        create_at: 100,
        edit_at: 0,
        delete_at: 200,
        message: "First revision",
      };
      res.writeHead(200, { "Content-Type": "application/json" }).end(
        JSON.stringify([
          {
            ...earlier,
            id: "d".repeat(26),
            edit_at: 200,
            delete_at: 300,
            message: "Second revision",
          },
          earlier,
        ]),
      );
      return "post-edit-history";
    }
    if (patch) {
      assert.equal(req.headers["content-type"], "application/json");
      const payload = JSON.parse(body.toString("utf8"));
      const accountText = "Правка **через аккаунт**\nСо второй строки";
      const accountEdit = payload.message === accountText;
      const expected = accountEdit
        ? { message: accountText }
        : { message: "Отредактировано ✎", props: { note: true } };
      assert.deepEqual(payload, expected);
      res.writeHead(200, { "Content-Type": "application/json" }).end(
        JSON.stringify({
          id: replyId,
          root_id: root,
          user_id: user,
          channel_id: channel,
          ...expected,
          ...(accountEdit && {
            message: "Rendered edit",
            message_source: accountText,
            create_at: 100,
            update_at: 302,
            edit_at: 302,
            delete_at: 0,
            type: "",
            hashtags: "",
            is_pinned: false,
          }),
        }),
      );
      return accountEdit ? "signed-patch-post" : "patch-post";
    }
    assert.equal(body.length, 0);
    res
      .writeHead(200, { "Content-Type": "application/json" })
      .end(JSON.stringify({ status: "OK" }));
    return rootRemove ? "delete-own-root" : "delete-post";
  }
  const path = "/api/v4/posts";
  const prefix = url.pathname === "/team/chat" + path;
  if (!prefix && url.pathname !== path) return;
  assert.equal(req.method, "POST");
  assert.equal(
    req.headers.authorization,
    prefix ? "Bearer fixture-prefixed-session" : "Bearer fixture-root-session",
  );
  assert.equal(req.headers.cookie, undefined);
  assert.equal(req.headers["content-type"], "application/json");
  const expected = {
    channel_id: channel,
    message: prefix ? "Ответ 👋\nв треде" : "Root **text**",
    ...(prefix && { root_id: root }),
    pending_post_id: prefix ? "fixture:reply" : "fixture:root",
  };
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  const submitted = submissions.respond(body, res, prefix, url.search);
  if (submitted) return submitted;
  assert.equal(url.search, prefix ? "?set_online=false" : "");
  assert.deepEqual(body, expected);
  res.writeHead(201, { "Content-Type": "application/json" }).end(
    JSON.stringify({
      ...expected,
      id: prefix ? replyId : root,
      user_id: user,
    }),
  );
  return prefix ? "create-post-reply" : "create-post-root";
}
