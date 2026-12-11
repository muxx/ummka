import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";

export function originalCacheFixture() {
  const original = Buffer.alloc(2 * 1024 * 1024 + 37);
  for (let i = 0; i < original.length; i++) original[i] = i % 239;
  const files: string[] = [];
  const policies: string[] = [];
  const images: string[] = [];
  const gates = new EventEmitter();
  const held = new Map(
    ["held", "image-held", "stale-image"].map(
      (name) => [name, once(gates, name)] as const,
    ),
  );
  const releaseImage = once(gates, "release-image");
  let holdRequests = 0;

  function handle(request: IncomingMessage, response: ServerResponse) {
    const path = request.url ?? "";
    const probe = "/cached-original-check/";
    if (path.startsWith(probe)) {
      const name = path.slice(probe.length);
      if (name === "release-image") {
        gates.emit(name);
        response.end();
      } else {
        const gate = held.get(name);
        assert(gate, `Unexpected cache check ${name}`);
        void gate.then(() => response.end());
      }
      return true;
    }
    const route =
      /^\/(Cache|PeerCache|NoCache|InvalidCache)%20Site\/api\/v4\/(config\/client\?format=old|files\/([a-z])\3{25}(?:\/(thumbnail|preview))?)$/.exec(
        path,
      );
    if (!route) return false;
    const [, site, operation, id, variant] = route;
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
    if (variant) {
      const visit = `${site}/${id}/${variant}`;
      const first = !images.includes(visit);
      images.push(visit);
      if (id === "z" && variant === "preview" && first) {
        response.write("old owner", () => gates.emit("stale-image"));
        void releaseImage.then(() => response.end(" stale completion"));
      } else if (id === "v" && variant === "preview" && first) {
        response.write("partial preview", () => gates.emit("image-held"));
      } else if (id === "e" && variant === "preview") {
        response.writeHead(200, { "Content-Length": "300" });
        response.write("short prefix", () => response.destroy());
      } else if ((id === "d" || id === "n") && variant === "preview") {
        const status = id === "d" ? 403 : 400;
        response.writeHead(status, { "Content-Type": "application/json" });
        response.end(
          JSON.stringify({
            id: "fixture.image",
            status_code: status,
          }),
        );
      } else {
        const content = id === "b" ? "" : id === "s" ? "same image" : visit;
        response.end(content);
      }
      return true;
    }
    assert(["Cache", "PeerCache"].includes(site));
    files.push(`${site}/${id}`);
    if (id === "h" && ++holdRequests === 1) {
      gates.emit("held");
      response.write("partial");
    } else if (id === "m" || id === "n") {
      response.write("# ");
      setImmediate(() => response.end("Title"));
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
      assert(id === "a" || id === "h" || id === "v");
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
      "Cache/m",
      "Cache/n",
      "Cache/v",
      "PeerCache/a",
    ]);
    assert.deepEqual(images.sort(), [
      "Cache/b/preview",
      "Cache/b/thumbnail",
      "Cache/d/preview",
      "Cache/d/thumbnail",
      "Cache/d/thumbnail",
      "Cache/e/preview",
      "Cache/n/preview",
      "Cache/n/thumbnail",
      "Cache/s/preview",
      "Cache/s/thumbnail",
      "Cache/v/preview",
      "Cache/v/preview",
      "Cache/v/thumbnail",
      "Cache/z/preview",
      "Cache/z/preview",
      ...(android ? ["NoCache/a/thumbnail"] : []),
      "PeerCache/v/thumbnail",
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
