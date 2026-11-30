import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";
import { acknowledgedHistory as data } from "../webview-check/stored-post-acknowledgements.ts";

export function storedPostAcknowledgementsFixture(
  prefix: string,
  userId: string,
  token: string,
) {
  const { channelId, rootId, replyId, peer, time } = data;
  const channel = `${prefix}/api/v4/channels/${channelId}/posts`;
  const thread = `${prefix}/api/v4/posts/${rootId}/thread`;
  const anchor = `${prefix}/api/v4/posts/${rootId}`;
  const expected = [channel, channel, channel, thread, anchor];
  const reads: string[] = [];
  let completed = false;
  let held: ServerResponse | undefined;
  let markHeld!: () => void;
  const reached = new Promise<void>((resolve) => {
    markHeld = resolve;
  });
  const participant = (user: string, acknowledgedAt: number) => ({
    user_id: user,
    post_id: rootId,
    channel_id: channelId,
    acknowledged_at: acknowledgedAt,
  });
  const post = (id: string, metadata: object | undefined) => ({
    id,
    channel_id: channelId,
    user_id: userId,
    root_id: id === replyId ? rootId : "",
    create_at: id === replyId ? time + 1 : time,
    update_at: time + 4,
    delete_at: 0,
    edit_at: 0,
    message: "Stored signed acknowledgement fixture",
    type: "",
    hashtags: "",
    is_pinned: false,
    metadata,
  });
  const requested = {
    priority: { priority: "important", requested_ack: true },
  };
  const participants = {
    ...requested,
    acknowledgements: [participant(userId, time), participant(peer, time + 1)],
  };
  const disabled = {
    priority: { priority: "important", requested_ack: false },
  };
  const full = post(rootId, participants);
  const reply = post(replyId, undefined);
  const page = (order: string[], root: ReturnType<typeof post>) => ({
    order,
    has_next: false,
    posts: { [rootId]: root, [replyId]: reply },
  });
  function send(res: ServerResponse, body: unknown) {
    res
      .writeHead(200, { "content-type": "application/json" })
      .end(JSON.stringify(body));
  }

  return {
    handle(req: IncomingMessage, res: ServerResponse, url: URL) {
      if (!expected.includes(url.pathname)) return false;
      assert.equal(req.method, "GET");
      assert.equal(req.headers.authorization, `Bearer ${token}`);
      assert.equal(req.headers.cookie, undefined);
      assert.equal(expected[reads.length], url.pathname);
      reads.push(url.pathname);
      switch (reads.length) {
        case 1:
          send(res, page([replyId, rootId], full));
          break;
        case 2:
          send(res, page([replyId], post(rootId, undefined)));
          break;
        case 3:
          held = res;
          markHeld();
          break;
        case 4:
          send(res, page([rootId, replyId], post(rootId, requested)));
          break;
        case 5:
          send(res, post(rootId, disabled));
          break;
      }
      return true;
    },
    async control(step: string | null) {
      if (step === "acknowledgement-history-held") await reached;
      else if (step === "acknowledgement-history-release") {
        assert.equal(reads.length, 4);
        assert.ok(held);
        send(held, page([replyId, rootId], full));
        held = undefined;
      } else if (step === "acknowledgement-history-complete") {
        assert.deepEqual(reads, expected);
        assert.equal(held, undefined);
        completed = true;
        console.log(
          "Stored acknowledgements verified two channel reads, one delayed channel read, one thread read, one exact post and zero reopen HTTP.",
        );
      } else return false;
      return true;
    },
    verify() {
      assert(completed);
      assert.deepEqual(reads, expected);
    },
  };
}
