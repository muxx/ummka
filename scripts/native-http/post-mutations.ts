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
      const first = "f".repeat(26);
      const kept = "g".repeat(26);
      const added = "h".repeat(26);
      const declined = "i".repeat(26);
      const signedEdits = [
        {
          label: "signed-patch-post",
          request: { message: accountText },
          rendered: "Rendered edit",
          fileIds: [first, kept],
        },
        {
          label: "signed-replace-post-files",
          request: {
            message: "Replace published file",
            file_ids: [kept, added],
          },
          fileIds: [added, kept],
        },
        {
          label: "signed-partial-post-files",
          request: {
            message: "Confirm partial edit",
            file_ids: [added, declined],
          },
          fileIds: [added],
        },
        {
          label: "signed-clear-post-files",
          request: { message: "Clear published files", file_ids: [] },
          fileIds: [],
        },
      ];
      const edit = signedEdits.find(
        ({ request }) => request.message === payload.message,
      );
      const expected = edit?.request ?? {
        message: "Отредактировано ✎",
        props: { note: true },
      };
      assert.deepEqual(payload, expected);
      const revision = edit ? 302 + signedEdits.indexOf(edit) : 0;
      res.writeHead(200, { "Content-Type": "application/json" }).end(
        JSON.stringify({
          id: replyId,
          root_id: root,
          user_id: user,
          channel_id: channel,
          ...expected,
          ...(edit && {
            message: edit.rendered ?? edit.request.message,
            ...(edit.rendered && { message_source: edit.request.message }),
            file_ids: edit.fileIds,
            create_at: 100,
            update_at: revision,
            edit_at: revision,
            delete_at: 0,
            type: "",
            hashtags: "",
            is_pinned: false,
          }),
        }),
      );
      return edit?.label ?? "patch-post";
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
