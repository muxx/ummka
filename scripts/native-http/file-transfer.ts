import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";

export function signedImageFixture(
  request: IncomingMessage,
  response: ServerResponse,
  prefix: string,
  authorization: string,
) {
  if (!request.url?.startsWith(prefix)) return false;
  const otherImage =
    /^(users\/(?:p{26}\/image\?_=32|q{26}\/image\?_=-32|r{26}\/image)|emoji\/([a-f])\2{25}\/image)$/.exec(
      request.url.slice(prefix.length),
    );
  if (otherImage) {
    assert.equal(request.method, "GET");
    assert.equal(request.headers.authorization, authorization);
    const variant = otherImage[2];
    if (variant === "d" || variant === "e" || variant === "f") {
      const status = variant === "e" ? 501 : 404;
      response.writeHead(status, { "Content-Type": "application/json" }).end(
        JSON.stringify({
          id:
            variant === "d"
              ? "app.emoji.get.no_result"
              : variant === "e"
                ? "api.emoji.disabled.app_error"
                : "fixture.not_a_missing_emoji",
          status_code: status,
        }),
      );
    } else if (variant === "c") {
      response
        .writeHead(200, {
          "Content-Type": "image/png",
          "Content-Length": 17 * 1024 * 1024,
        })
        .flushHeaders();
      response.end();
    } else {
      response
        .writeHead(200, {
          "Content-Type": "image/png",
          "Cache-Control": "private",
        })
        .end(
          variant === "b"
            ? ""
            : readFileSync(
                new URL(
                  "../../src-tauri/icons/linux/hicolor/48x48/apps/ummka.png",
                  import.meta.url,
                ),
              ),
        );
    }
    return true;
  }
  return false;
}

export function fileTransferFixture() {
  const visits: string[] = [];
  const events = new EventEmitter();
  const headers = once(events, "headers");
  const selected = new Map(
    ["i", "j", "k"].map((id) => [id, once(events, `export-${id}`)]),
  );
  const closed = Promise.all(["h", "r", "w"].map((id) => once(events, id)));
  const original = Buffer.alloc(2 * 1024 * 1024 + 17);
  for (let i = 0; i < original.length; i++) original[i] = i % 251;

  function handle(request: IncomingMessage, response: ServerResponse) {
    const path = request.url ?? "";
    if (
      signedImageFixture(
        request,
        response,
        "/Files%20Site//A%2FB/api/v4/",
        "Bearer file-fixture-Files",
      )
    )
      return true;
    const teamImage =
      /^\/Files%20Site\/\/A%2FB\/api\/v4\/teams\/t{26}\/image\?_=([0-9]+)$/.exec(
        path,
      );
    if (teamImage) {
      assert.equal(request.method, "GET");
      assert.equal(request.headers.authorization, "Bearer file-fixture-Files");
      const version = teamImage[1];
      response
        .writeHead(version === "31" ? 403 : 200, {
          "Content-Type": "image/png",
          "Cache-Control": ["no-store", "private, max-age=86400"],
          ETag:
            version === "28" ? ["28", "0"] : version === "29" ? "0" : version,
        })
        .end(
          version === "30"
            ? "broken"
            : readFileSync(
                new URL(
                  "../../src-tauri/icons/linux/hicolor/48x48/apps/ummka.png",
                  import.meta.url,
                ),
              ),
        );
      return true;
    }
    if (path === "/file-transfer-check/headers") {
      void headers.then(() => response.end("OK"));
      return true;
    }
    if (path === "/file-transfer-check/closed") {
      void closed.then(() => response.end("OK"));
      return true;
    }
    if (path.startsWith("/file-export-check/")) {
      const ready = selected.get(path.slice("/file-export-check/".length));
      assert(ready);
      void ready.then(() => response.end("OK"));
      return true;
    }
    const match =
      /^\/(Files|Peer)%20Site\/\/A%2FB\/api\/v4\/files\/([a-z])\2{25}(?:\/(thumbnail|preview))?$/.exec(
        path,
      );
    if (!match) return false;
    const [, site, id, representation = "original"] = match;
    assert.equal(request.method, "GET");
    assert.equal(request.headers.authorization, `Bearer file-fixture-${site}`);
    assert.equal(request.headers.range, undefined);
    visits.push(`${site}/${id}/${representation}`);
    switch (id) {
      case "a":
        if (representation === "original") {
          response.setHeader("Content-Length", original.length);
          function* pieces() {
            for (let i = 0; i < original.length; i += 8192)
              yield original.subarray(i, i + 8192);
          }
          Readable.from(pieces()).pipe(response);
        } else {
          response.end(
            representation === "preview"
              ? Buffer.from([0, 1])
              : Buffer.from([255, 0, 2]),
          );
        }
        break;
      case "b":
        response.end();
        break;
      case "c":
        response.write("a");
        response.end("b");
        break;
      case "d":
        response.writeHead(206, { "Content-Range": "bytes 2-3/4" }).end("ab");
        break;
      case "e":
        response.writeHead(403, { "First-Inaccessible-File-Time": "1" }).end(
          JSON.stringify({
            id: "fixture.retention",
            message: "file-fixture-Files",
            request_id: "file-403",
          }),
        );
        break;
      case "g":
        response
          .writeHead(200, { "Content-Length": 12 })
          .write("short", () => response.destroy());
        break;
      case "i":
      case "j":
      case "k":
        response
          .writeHead(200, { "Content-Length": "300" })
          .write("partial", () => events.emit(`export-${id}`));
        break;
      case "h":
      case "r":
      case "w":
        response.once("close", () => events.emit(id));
        if (id === "h") events.emit("headers");
        else
          response.writeHead(200, { "Content-Length": 100 }).write("partial");
        break;
      default:
        assert.fail("Unexpected native file ID");
    }
    return true;
  }
  function verify(desktop: boolean) {
    const expected = [
      "a/original",
      "a/thumbnail",
      "a/preview",
      "b/original",
      "c/original",
      "d/original",
      "e/original",
      "g/original",
      "h/original",
      "r/original",
      "w/original",
      "b/original",
      "b/original",
    ].map((entry) => `Files/${entry}`);
    expected.push("Peer/a/preview");
    if (desktop)
      expected.push(
        ...["a", "g", "e", "b", "i", "j", "k"].map(
          (id) => `Files/${id}/original`,
        ),
      );
    assert.deepEqual(visits.sort(), expected.sort());
  }
  return { handle, verify };
}
