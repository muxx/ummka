import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";

const base = "/team/chat/api/v4";
const ownPresenceCheck = "own-presence-check";

export function ownPresenceFixture(userId: string) {
  let active = false;
  let reads = 0;
  return async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "https://fixture");
    const step = url.searchParams.get(ownPresenceCheck);
    function json(value: unknown) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(value));
    }
    function signed(method: string) {
      assert.equal(req.method, method);
      assert.equal(req.headers.cookie, undefined);
      assert.equal(
        req.headers.authorization,
        "Bearer fixture-prefixed-session",
      );
    }
    if (url.pathname === `${base}/system/ping` && step) {
      signed("GET");
      if (step === "begin") {
        assert(!active);
        reads = 0;
        active = true;
      } else if (step === "paused") {
        assert(active);
        assert.equal(reads, 1);
      } else if (step === "finish") {
        assert(active);
        assert.equal(reads, 2);
        active = false;
      } else assert.fail(`Unexpected own presence check ${step}`);
      json({ reads });
      return true;
    }
    if (!active || url.pathname !== `${base}/users/status/ids`) return false;
    signed("POST");
    assert.equal(url.search, "");
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    assert.deepEqual(JSON.parse(Buffer.concat(chunks).toString()), [userId]);
    const status = ["dnd", "online"][reads++];
    assert(status, "Unexpected extra status request");
    json([
      {
        user_id: userId,
        status,
        manual: true,
        last_activity_at: 0,
        dnd_end_time: 0,
      },
    ]);
    return true;
  };
}
