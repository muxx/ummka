import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { type AddressInfo, connect } from "node:net";
import type { Duplex } from "node:stream";
import { test } from "node:test";
import { upgradeEventSocket } from "./event-socket.ts";

test("the server-frame fixture observes EOF after an incoming application ping", async (t) => {
  const server = createServer();
  let upgraded!: Duplex;
  server.on("upgrade", (request, socket) => {
    upgraded = socket;
    upgradeEventSocket(request, socket);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  const client = connect(port, "127.0.0.1");
  t.after(() => {
    client.destroy();
    upgraded?.destroy();
    return new Promise<void>((resolve) => server.close(() => resolve()));
  });
  await once(client, "connect");
  client.write(
    "GET /api/v4/websocket HTTP/1.1\r\n" +
      `Host: 127.0.0.1:${port}\r\n` +
      "Connection: Upgrade\r\nUpgrade: websocket\r\n" +
      "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n" +
      "Sec-WebSocket-Version: 13\r\n\r\n",
  );
  const [response] = await once(client, "data");
  assert.match(String(response), /^HTTP\/1\.1 101 Switching Protocols/);
  const closed = once(upgraded, "close", { signal: AbortSignal.timeout(1000) });
  const ping = Buffer.from(JSON.stringify({ seq: 1, action: "ping" }));
  // One masked text frame, immediately followed by TCP FIN. A zero mask is
  // sufficient for this fixed fixture and keeps the data byte-for-byte stable.
  client.end(
    Buffer.concat([Buffer.from([0x81, 0x80 | ping.length, 0, 0, 0, 0]), ping]),
  );
  await closed;
});
