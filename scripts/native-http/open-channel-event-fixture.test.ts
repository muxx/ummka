import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { openChannelEventFixture } from "./open-channel-event-fixture.ts";

test("keeps the signed root deletion ahead of an overlapping thread read in the focus fixture", async (t) => {
  const fixture = openChannelEventFixture();
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (!(await fixture.handle(req, res, url))) res.writeHead(500).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    return new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const port = (server.address() as AddressInfo).port;
  const read = (path: string) =>
    fetch(`http://127.0.0.1:${port}/team/chat/secondary/api/v4/${path}`, {
      headers: { Authorization: "Bearer fixture-second-session" },
    });
  const step = (name: string) => fixture.control(`event-window-${name}`);
  const root = "a".repeat(26);
  const reply = "q".repeat(26);
  const exact = `posts/${root}/thread?direction=down&collapsedThreads=false`;

  await step("flat");
  await step("first");
  const history = read(`channels/${"c".repeat(26)}/posts`);
  await step("during");
  await (await history).json();
  await step("reply");
  assert.equal((await read(exact)).status, 200);

  await step("delete-root");
  // HTTP can reach the app while its WebSocket notice is still in flight.
  const overlap = await read(exact);
  assert.equal(overlap.status, 200);
  assert.deepEqual((await overlap.json()).order, [root, reply]);

  await step("root-deletion-observed");
  assert.equal((await read(exact)).status, 404);
  assert.equal((await read(`posts/${reply}`)).status, 404);
});
