import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";
import { buffer } from "node:stream/consumers";
import { acknowledgementFixture as data } from "../webview-check/post-acknowledgements.ts";

export function postAcknowledgementsFixture(
  prefix: string,
  userId: string,
  token: string,
) {
  const root = `${prefix}/api/v4/users/me/posts/`;
  const expected = [
    ["POST", data.confirmed],
    ["DELETE", data.confirmed],
    ["DELETE", data.expired],
    ["POST", data.lost],
  ];
  const received: unknown[] = [];
  return {
    async handle(req: IncomingMessage, res: ServerResponse, url: URL) {
      if (!url.pathname.startsWith(root) || !url.pathname.endsWith("/ack"))
        return false;
      const postId = url.pathname.slice(root.length, -"/ack".length);
      const write = [req.method, postId];
      assert.deepEqual(write, expected[received.length]);
      assert.equal(url.search, "");
      assert.equal(req.headers.authorization, `Bearer ${token}`);
      assert.equal(req.headers.cookie, undefined);
      assert.equal(req.headers["content-type"], undefined);
      assert.equal((await buffer(req)).length, 0);
      received.push(write);
      if (postId === data.lost) {
        req.socket.destroy();
        return true;
      }
      const row = {
        user_id: userId,
        post_id: postId,
        channel_id: data.channelId,
        acknowledged_at: data.acknowledgedAt,
        remote_id: data.remoteId,
      };
      const expired = postId === data.expired;
      const body = expired
        ? { id: data.deadline, status_code: 403 }
        : req.method === "POST"
          ? row
          : { status: "OK" };
      res.writeHead(expired ? 403 : 200, {
        "content-type": "application/json",
      });
      res.end(JSON.stringify(body));
      return true;
    },
    verify() {
      assert.deepEqual(received, expected);
      console.log(
        "Signed prefixed acknowledgement writes verified with no retry.",
      );
    },
  };
}
