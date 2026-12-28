import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";

export function threadRevisitFixture(
  channel: string,
  team: string,
  author: string,
) {
  const post = (id: string, root: string, time: number, message: string) => ({
    id,
    channel_id: channel,
    user_id: author,
    root_id: root,
    create_at: time,
    update_at: time,
    delete_at: 0,
    edit_at: 0,
    type: "",
    hashtags: "",
    is_pinned: false,
    message,
  });
  const all = Array.from("ABCDEFGHIJK", (letter, index) => {
    const id = ("visit" + letter.toLowerCase()).padEnd(26, "0");
    const root = post(id, "", 10 + index, "Discussion " + letter);
    const replies = Array.from(
      { length: index === 0 ? 36 : index < 6 ? 1 : index < 8 ? 5 : 15 },
      (_, n) =>
        post(
          id.slice(0, 6) + String(n + 1).padStart(20, "0"),
          id,
          100 + n,
          "Reading " + letter + " reply " + (n + 1),
        ),
    );
    return { root, replies };
  });
  // G through K exercise the reader directly, outside the six-row inbox.
  const discussions = all.slice(0, 6);
  let phase: "before" | "active" | "finished" = "before";
  let blocked = false,
    held = 0;
  let release: (() => void) | undefined;
  let barrier = Promise.resolve(),
    arrival = Promise.resolve();
  let arrived: (() => void) | undefined;
  return async (
    req: IncomingMessage,
    res: ServerResponse,
    path: string,
    query: Record<string, string>,
  ) => {
    if (path === "system/ping" && query.step?.startsWith("revisit-")) {
      assert.equal(req.headers.authorization, undefined);
      if (query.step === "revisit-start") phase = "active";
      else if (query.step === "revisit-hold") {
        blocked = true;
        arrival = new Promise<void>((resolve) => {
          arrived = resolve;
        });
        barrier = new Promise<void>((resolve) => {
          release = resolve;
        });
      } else if (query.step === "revisit-wait") {
        await arrival;
      } else if (query.step === "revisit-release") {
        assert(held > 0, "The warm visit must race a real held HTTP read");
        blocked = false;
        release?.();
      } else if (query.step === "revisit-end") phase = "finished";
      else throw Error("Unknown thread revisit step");
      res.writeHead(204).end();
      return true;
    }
    const discussion = all.find(
      (d) =>
        path.startsWith("posts/" + d.root.id) ||
        path.endsWith("/threads/" + d.root.id),
    );
    // Already visited roots remain available to the account's signed fill after
    // the foreground revisit scenario returns to the preceding inbox.
    if (
      phase !== "active" &&
      (phase !== "finished" ||
        !discussion ||
        path !== `posts/${discussion.root.id}/thread`)
    )
      return false;
    if (!discussion && path !== `users/me/teams/${team}/threads`) return false;
    assert.equal(req.headers.authorization, "Bearer fixture-browser-action");
    assert.equal(req.method, "GET");
    if (discussion === discussions[0] && blocked) {
      held++;
      arrived?.();
      await barrier;
    }
    const row = (d: (typeof discussions)[number]) => ({
      id: d.root.id,
      post: d.root,
      reply_count: d.replies.length,
      last_reply_at: 190,
      last_viewed_at: 190,
      unread_replies: 0,
      unread_mentions: 0,
      is_urgent: false,
      participants: [{ id: author }],
      delete_at: 0,
    });
    let result: object;
    if (!discussion)
      result = {
        total: 6,
        total_unread_threads: 0,
        total_unread_mentions: 0,
        total_unread_urgent_mentions: 0,
        threads: query.totalsOnly ? null : discussions.map(row),
      };
    else if (path.endsWith("/info"))
      result = {
        channel_id: channel,
        channel_type: "P",
        channel_display_name: "Design",
        has_joined_channel: true,
        team_id: team,
        team_type: "O",
        team_display_name: "Browser team",
        has_joined_team: true,
      };
    else if (path.endsWith("/thread")) {
      const up = query.direction === "up";
      // An unbounded first call seeds the previous complete end in SQLite.
      const seed =
        !discussions.includes(discussion) &&
        !query.fromCreateAt &&
        !query.fromPost;
      const available = seed
        ? discussion.replies.slice(0, discussion.replies.length === 5 ? 3 : 14)
        : discussion.replies;
      const replies = available.filter(
        (r) =>
          !query.fromCreateAt ||
          (up
            ? r.create_at < Number(query.fromCreateAt)
            : r.create_at > Number(query.fromCreateAt)),
      );
      if (up) replies.reverse();
      const posts = [{ ...discussion.root, is_following: true }, ...replies];
      result = {
        order: posts.map((p) => p.id),
        posts: Object.fromEntries(posts.map((p) => [p.id, p])),
        has_next: false,
        first_inaccessible_post_time: 0,
        prev_post_id: "",
        next_post_id: "",
      };
    } else
      result = path.startsWith("posts/") ? discussion.root : row(discussion);
    res
      .writeHead(200, { "Content-Type": "application/json" })
      .end(JSON.stringify(result));
    return true;
  };
}
