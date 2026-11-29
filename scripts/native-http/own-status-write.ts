import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";

export function truncateStatusAcknowledgement(response: ServerResponse) {
  response.writeHead(200, {
    "Content-Type": "application/json",
    "Content-Length": 64,
  });
  response.write("{", () => response.destroy());
}

export async function respondToOwnStatusWrite(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  userId: string,
  onPending: () => void,
) {
  if (url.pathname !== `/team/chat/api/v4/users/${userId}/status`) return false;
  assert.equal(request.method, "PUT");
  assert.equal(url.search, "");
  assert.equal(
    request.headers.authorization,
    "Bearer fixture-prefixed-session",
  );
  assert.equal(request.headers.cookie, undefined);
  assert.equal(request.headers["content-type"], "application/json");
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  const body = JSON.parse(Buffer.concat(chunks).toString());
  if (body?.status === "offline") {
    assert.deepEqual(body, { user_id: userId, status: "offline" });
    truncateStatusAcknowledgement(response);
    return "own-presence-unconfirmed-write";
  }
  if (body?.status === "away") {
    assert.deepEqual(body, { user_id: userId, status: "away" });
    onPending();
    return "presence-write-headers";
  }
  const fromAccount = body?.dnd_end_time === 1700003729;
  assert.deepEqual(body, {
    user_id: userId,
    status: "dnd",
    dnd_end_time: fromAccount ? 1700003729 : 1700003609,
  });
  response.writeHead(200, { "Content-Type": "application/json" }).end(
    JSON.stringify({
      user_id: userId,
      status: "dnd",
      manual: true,
      last_activity_at: 1700000000123,
      dnd_end_time: fromAccount ? 1700003700 : 1700003580,
    }),
  );
  return fromAccount ? "account-own-presence" : "update-own-presence";
}
