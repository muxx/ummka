import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";
import { respondToAccount } from "./account.ts";
import { respondToWorkspace } from "./workspace.ts";

const prefix = "/account-history/api/v4/";
const team = "Team0123456789012345678901";
const channel = "d".repeat(26);
const user = "f".repeat(26);

export function accountHistoryFixture() {
  const post = (id: string, root: string, time: number, message: string) => ({
    id,
    channel_id: channel,
    user_id: user,
    root_id: root,
    type: "",
    hashtags: "",
    is_pinned: false,
    reply_count: 0,
    create_at: time,
    update_at: time,
    edit_at: 0,
    delete_at: 0,
    message,
    is_following: true,
  });
  const roots = Array.from({ length: 26 }, (_, index) =>
    post(
      String(index + 1).padStart(26, "r"),
      "",
      200 - index,
      `Followed discussion ${index + 1}`,
    ),
  );
  const first = roots[0],
    last = roots[25];
  const replies = Array.from({ length: 131 }, (_, index) =>
    post(
      String(index + 1).padStart(26, "p"),
      last.id,
      1000 + index,
      `Prepared answer ${index + 1}`,
    ),
  );
  last.reply_count = replies.length;
  const pages = new Set<string>();
  const channelPages = new Set<string>();
  const served = new Set<string>();
  const received: string[] = [];
  function page(rows: typeof roots) {
    return {
      order: rows.map((r) => r.id),
      posts: Object.fromEntries(rows.map((r) => [r.id, r])),
      first_inaccessible_post_time: 0,
      prev_post_id: "",
      next_post_id: "",
    };
  }
  return {
    async handle(req: IncomingMessage, res: ServerResponse, url: URL) {
      if (!url.pathname.startsWith(prefix)) return false;
      const path = url.pathname.slice(prefix.length),
        query = url.searchParams;
      if (path === "system/ping" && query.has("prepared")) {
        assert.deepEqual([...pages], ["first", roots[24].id]);
        assert.equal(served.size, 26);
        assert(channelPages.has(channel));
        assert(
          !received.some(
            (p) => p.endsWith("/view") || /\/read(?:\/|$)/u.test(p),
          ),
        );
        res.writeHead(204).end();
        return true;
      }
      received.push(`${req.method} ${path}`);
      assert.equal(req.headers.authorization, "Bearer fixture-browser-action");
      const send = (body: object) =>
        res
          .writeHead(200, { "Content-Type": "application/json" })
          .end(JSON.stringify(body));
      if (path === "config/client") {
        // REST is ready before this fixture provides any WebSocket route.
        send({
          CollapsedThreads: "always_on",
          Version: "10.10.3",
        });
      } else if (
        path === `users/me/teams/${team}/threads` &&
        query.get("threadsOnly") === "true"
      ) {
        assert.equal(query.get("unread"), "false");
        const before = query.get("before");
        if (before) assert.equal(before, roots[24].id);
        pages.add(before ?? "first");
        send({
          threads: (before ? [last] : roots.slice(0, 25)).map((row) => ({
            id: row.id,
            post: row,
            delete_at: 0,
            reply_count: row === last ? 131 : 0,
            last_reply_at: 2000,
            last_viewed_at: row === last ? replies[123].create_at : 0,
            unread_replies: row === last ? 7 : 0,
            unread_mentions: 0,
            is_urgent: false,
            participants: [],
          })),
        });
      } else if (path.startsWith("posts/") && path.endsWith("/thread")) {
        const root = roots.find((r) => r.id === path.split("/")[1]);
        assert(root);
        served.add(root.id);
        const up = query.get("direction") === "up",
          cursor = Number(query.get("fromCreateAt"));
        const selected =
          root === last
            ? replies.filter(
                (r) =>
                  !cursor || (up ? r.create_at < cursor : r.create_at > cursor),
              )
            : [];
        if (up) selected.reverse();
        send({
          ...page([root, ...selected.slice(0, 60)]),
          has_next: selected.length > 60,
        });
      } else if (/^channels\/[^/]+\/posts$/u.test(path)) {
        const id = path.split("/")[1];
        channelPages.add(id);
        send(page(id === channel ? [first] : []));
      } else {
        const common = new URL(url);
        common.pathname = `/browser-action-check/api/v4/${path}`;
        const handled =
          (await respondToWorkspace(req, res, common, user, true)) ??
          respondToAccount(req, res, common, user, () => {});
        assert(handled, `Unexpected account history request ${path}`);
      }
      return true;
    },
  };
}
