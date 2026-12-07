import assert from "node:assert/strict";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { eventTextFrame, upgradeEventSocket } from "./event-socket.ts";
import { sendWindowMembershipEvents } from "./window-membership-events.ts";

export function windowEventsFixture() {
  const channel = "b".repeat(26);
  const queue = "w".repeat(26);
  const replacement = "n".repeat(26);
  const textFile = "t".repeat(26);
  const imageFile = "f".repeat(26);
  let visits = 0;
  let firstSocket: Duplex | undefined;
  let releasedWhileHeld = false;
  const hello = (connection_id: string) =>
    eventTextFrame(
      JSON.stringify({
        event: "hello",
        seq: 0,
        data: { connection_id },
        broadcast: {},
      }),
    );
  const post = (
    seq: number,
    event = "post_edited",
    id = seq,
    detail: Record<string, unknown> = {},
    recipient?: string,
    props?: Record<string, unknown> | string,
    fileIds: readonly string[] = [],
  ) => {
    const body = JSON.stringify({
      channel_id: channel,
      id: String(id).padStart(26, "0"),
      root_id: "",
      delete_at: 0,
      message: "fixture private content",
      file_ids: fileIds,
      props: typeof props === "string" ? undefined : props,
    });
    return eventTextFrame(
      JSON.stringify({
        event,
        seq,
        broadcast: { channel_id: channel, user_id: recipient },
        data: {
          post:
            typeof props === "string" ? `${body.slice(0, -1)},${props}}` : body,
          ...detail,
        },
      }),
    );
  };
  const secondPost = post(
    2,
    "posted",
    2,
    {
      mentions: ["p".repeat(26)],
      followers: JSON.stringify(["Abc01234567890123456789012"]),
      channel_type: "O",
      channel_display_name: "Releases",
      sender_name: "Build Bot",
    },
    undefined,
    {
      from_webhook: "true",
      override_username: "Build Bot",
      private_url: "https://example.invalid/fixture",
    },
  );
  return {
    control(step: string | null) {
      if (step !== "window-history-held") return false;
      assert(
        visits === 1 && firstSocket && !firstSocket.destroyed,
        "Expected the first connected window with its edit pending",
      );
      firstSocket.write(secondPost);
      releasedWhileHeld = true;
      firstSocket = undefined;
      return true;
    },
    upgrade(req: IncomingMessage, socket: Duplex) {
      const url = new URL(req.url ?? "/", "https://localhost");
      assert.equal(url.pathname, "/team/chat/api/v4/websocket");
      assert.equal(
        req.headers.authorization,
        "Bearer fixture-prefixed-session",
      );
      assert.equal(req.headers.cookie, undefined);
      visits++;
      if (visits === 5 || visits === 6) {
        upgradeEventSocket(req, socket);
        sendWindowMembershipEvents(socket, url, visits === 6, post);
        return;
      }
      const expected = [
        "?connection_id=&sequence_number=0",
        `?connection_id=${queue}&sequence_number=1`,
        `?connection_id=${queue}&sequence_number=44`,
        `?connection_id=${replacement}&sequence_number=1`,
      ];
      assert.equal(url.search, expected[visits - 1]);
      console.log("Window event fixture accepted connection", visits);
      upgradeEventSocket(req, socket);
      if (visits === 1) {
        firstSocket = socket;
        socket.write(Buffer.concat([hello(queue), post(1)]));
      } else if (visits === 2) {
        socket.end(
          Buffer.concat([
            post(1),
            secondPost,
            post(3, "post_edited", 2, { sender_name: "ignored edit" }),
            post(4, "post_deleted", 2, { image: "true" }),
            post(
              5,
              "posted",
              5,
              {
                mentions: JSON.stringify(["Abc01234567890123456789012"]),
                followers: JSON.stringify(["p".repeat(26)]),
                channel_type: "invalid",
                channel_display_name: "Untrusted partial fields",
                sender_name: 17,
                image: "true",
                otherFile: false,
              },
              undefined,
              '"props":false,"props":[1]',
              [imageFile],
            ),
            post(6, "posted", 6),
            post(7, "posted", 7, { sender_name: "@other" }, "p".repeat(26)),
            ...[
              {
                detail: { channel_type: "O", channel_display_name: "Releases" },
              },
              {
                detail: {
                  channel_type: "P",
                  channel_display_name: "Private room",
                },
              },
              {
                detail: { channel_type: "D", channel_display_name: "@sender" },
              },
              {
                detail: {
                  channel_type: "G",
                  channel_display_name: "alpha, reader, sender",
                },
              },
              { detail: { otherFile: "true" }, files: [textFile] },
              {
                detail: { image: "true", otherFile: "true" },
                files: [imageFile],
              },
              {
                detail: { image: "true", otherFile: "true" },
                files: [textFile, imageFile],
              },
            ].map(({ detail, files }, index) => {
              const seq = index + 8;
              return post(
                seq,
                "posted",
                seq,
                { sender_name: "@sender", ...detail },
                undefined,
                undefined,
                files,
              );
            }),
            post(
              15,
              "posted",
              15,
              {
                channel_type: "O",
                channel_display_name: "Releases",
                sender_name: "@webhook-owner",
              },
              undefined,
              { from_webhook: "true" },
            ),
            ...Array.from({ length: 25 }, (_, index) => post(index + 16)),
            eventTextFrame(
              JSON.stringify({
                event: "thread_read_changed",
                seq: 41,
                data: { timestamp: 4100 },
                broadcast: {
                  channel_id: channel,
                  user_id: "Abc01234567890123456789012",
                },
              }),
            ),
            eventTextFrame(
              JSON.stringify({
                event: "thread_updated",
                seq: 42,
                data: {
                  thread: JSON.stringify({
                    id: "t".repeat(26),
                    unread_replies: 1,
                  }),
                },
                broadcast: {
                  team_id: "g".repeat(26),
                  user_id: "Abc01234567890123456789012",
                },
              }),
            ),
            eventTextFrame(
              JSON.stringify({
                event: "thread_follow_changed",
                seq: 43,
                data: { thread_id: "t".repeat(26), state: false },
                broadcast: {
                  team_id: "g".repeat(26),
                  user_id: "Abc01234567890123456789012",
                },
              }),
            ),
            Buffer.from([0x88, 2, 0x03, 0xe8]),
          ]),
        );
      } else if (visits === 3) {
        socket.write(
          Buffer.concat([hello(replacement), post(1, "post_deleted")]),
        );
      } else {
        socket.write(post(1, "post_deleted"));
      }
    },
    verify(platform: "macos" | "android") {
      assert.equal(releasedWhileHeld, platform === "android");
      assert.equal(visits, 6);
    },
  };
}
