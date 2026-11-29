import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";

export function originalCacheFixture() {
  const original = Buffer.alloc(2 * 1024 * 1024 + 37);
  for (let i = 0; i < original.length; i++) original[i] = i % 239;
  const files: string[] = [];
  const policies: string[] = [];
  const gates = new EventEmitter();
  const held = once(gates, "held");
  let holdRequests = 0;

  function handle(request: IncomingMessage, response: ServerResponse) {
    const path = request.url ?? "";
    if (path === "/cached-original-check/held") {
      void held.then(() => response.end());
      return true;
    }
    const route =
      /^\/(Cache|PeerCache|NoCache|InvalidCache)%20Site\/api\/v4\/(config\/client\?format=old|files\/([a-z])\3{25})$/.exec(
        path,
      );
    if (!route) return false;
    const [, site, operation, id] = route;
    assert.equal(request.method, "GET");
    assert.equal(
      request.headers.authorization,
      `Bearer original-fixture-${site}`,
    );
    assert.equal(request.headers.cookie, undefined);
    if (operation.startsWith("config/")) {
      policies.push(site);
      response.setHeader("Content-Type", "application/json");
      response.end(
        JSON.stringify(
          site === "InvalidCache"
            ? {}
            : {
                EnableMobileFileDownload: site === "NoCache" ? "false" : "true",
              },
        ),
      );
      return true;
    }
    assert(["Cache", "PeerCache"].includes(site));
    files.push(`${site}/${id}`);
    if (id === "h" && ++holdRequests === 1) {
      gates.emit("held");
      response.write("partial");
    } else if (id === "b") {
      response.end();
    } else if (id === "d") {
      response
        .writeHead(403, { "Content-Type": "application/json" })
        .end('{"id":"api.file.app_error","status_code":403}');
    } else if (id === "e") {
      response.writeHead(200, { "Content-Length": "300" });
      response.write("short prefix", () => response.destroy());
    } else {
      assert(id === "a" || id === "h");
      response.setHeader("Content-Length", original.length);
      function* chunks() {
        for (let i = 0; i < original.length; i += 8192)
          yield original.subarray(i, i + 8192);
      }
      Readable.from(chunks()).pipe(response);
    }
    return true;
  }
  function verify(android: boolean) {
    assert.deepEqual(files.sort(), [
      "Cache/a",
      "Cache/a",
      "Cache/b",
      "Cache/d",
      "Cache/e",
      "Cache/h",
      "Cache/h",
      "PeerCache/a",
    ]);
    assert.deepEqual(
      policies.sort(),
      android
        ? [
            "Cache",
            "Cache",
            "Cache",
            "Cache",
            "Cache",
            "Cache",
            "Cache",
            "InvalidCache",
            "NoCache",
            "PeerCache",
          ]
        : [],
    );
  }
  return { handle, verify };
}
