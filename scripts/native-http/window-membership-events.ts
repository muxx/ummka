import assert from "node:assert/strict";
import type { Duplex } from "node:stream";
import { eventTextFrame } from "./event-socket.ts";

const recipient = "Abc01234567890123456789012";
const peer = "p".repeat(26);
const room = "c".repeat(26);
const teamless = "g".repeat(26);
const team = "Team0123456789012345678901";
const queue = "m".repeat(26);

export function sendWindowMembershipEvents(
  socket: Duplex,
  url: URL,
  replay: boolean,
  post: (seq: number) => Buffer,
) {
  const start = replay ? Number(url.searchParams.get("sequence_number")) : 1;
  assert.equal(
    url.searchParams.get("connection_id"),
    replay ? queue : "n".repeat(26),
  );
  assert(Number.isInteger(start) && start >= 1 && start <= 3);
  if (!replay) {
    socket.write(
      eventTextFrame(
        JSON.stringify({
          event: "hello",
          seq: 0,
          data: { connection_id: queue },
          broadcast: {},
        }),
      ),
    );
  }
  function member(seq: number, event: string, data: object, broadcast: object) {
    return eventTextFrame(JSON.stringify({ seq, event, data, broadcast }));
  }
  const frames = [
    post(1),
    member(
      2,
      "user_removed",
      { user_id: peer, remover_id: peer },
      { channel_id: room, user_id: "" },
    ),
    member(
      3,
      "user_removed",
      { channel_id: room, remover_id: peer },
      { user_id: recipient, channel_id: "" },
    ),
    member(
      4,
      "user_added",
      { user_id: recipient, team_id: team },
      { user_id: recipient, channel_id: room },
    ),
    member(
      5,
      "user_added",
      { user_id: recipient, team_id: "" },
      { channel_id: teamless, user_id: "" },
    ),
    post(6),
  ];
  socket.write(Buffer.concat(frames.slice(start - 1)));
}
