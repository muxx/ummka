import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";

export async function respondToOwnStatusWrite(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  userId: string,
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
  assert.deepEqual(JSON.parse(Buffer.concat(chunks).toString()), {
    user_id: userId,
    status: "dnd",
    dnd_end_time: 1700003609,
  });
  response.writeHead(200, { "Content-Type": "application/json" }).end(
    JSON.stringify({
      user_id: userId,
      status: "dnd",
      manual: true,
      last_activity_at: 1700000000123,
      dnd_end_time: 1700003580,
    }),
  );
  return true;
}
