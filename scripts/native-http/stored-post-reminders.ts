import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";
import { reminderHistory } from "../webview-check/stored-post-reminders.ts";

export function storedPostRemindersFixture(
  prefix: string,
  owner: string,
  token: string,
) {
  const { channelId, ids, targets, text, username } = reminderHistory;
  const channel = `${prefix}/api/v4/channels/${channelId}/posts`;
  const anchor = (id: string) => `${prefix}/api/v4/posts/${id}`;
  const expected = [channel, anchor(ids[0]), anchor(ids[1])];
  const reads: string[] = [];
  let completed = false;
  const time = 1730000000000;
  const row = (index: number, props: object, updateAt = time + index) => ({
    id: ids[index],
    channel_id: channelId,
    user_id: owner,
    root_id: "",
    create_at: time + index,
    update_at: updateAt,
    delete_at: 0,
    edit_at: 0,
    message: text,
    type: index === 7 ? "" : "reminder",
    hashtags: "",
    is_pinned: false,
    props,
  });
  const posts = ids.map((_, index) =>
    row(index, {
      post_id: index < 6 ? targets[index] : targets[0],
      team_name: index < 2 ? "winter" : index === 6 ? "api" : "",
      username,
      target_time: 1900000000,
    }),
  );

  function send(res: ServerResponse, status: number, body: unknown) {
    res
      .writeHead(status, { "content-type": "application/json" })
      .end(JSON.stringify(body));
  }

  return {
    handle(req: IncomingMessage, res: ServerResponse, url: URL) {
      if (!expected.includes(url.pathname)) return false;
      assert.equal(req.method, "GET");
      assert.equal(req.headers.authorization, `Bearer ${token}`);
      assert.equal(req.headers.cookie, undefined);
      assert.equal(url.pathname, expected[reads.length]);
      reads.push(url.pathname);
      if (url.pathname === channel)
        send(res, 200, {
          order: [...ids].reverse(),
          has_next: false,
          posts: Object.fromEntries(posts.map((post) => [post.id, post])),
        });
      else if (url.pathname === anchor(ids[0]))
        send(res, 200, row(0, {}, time + 20));
      else send(res, 403, { status_code: 403, id: "fixture.reminder.denied" });
      return true;
    },
    control(step: string | null) {
      if (step !== "reminder-history-complete") return false;
      assert.deepEqual(reads, expected);
      completed = true;
      console.log(
        "Stored reminders verified signed timeline, canonical edit, refusal, deletion and zero reopen HTTP.",
      );
      return true;
    },
    verify() {
      assert(completed);
      assert.deepEqual(reads, expected);
    },
  };
}
